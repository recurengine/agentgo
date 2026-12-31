package domain

import (
	"encoding/binary"
	"encoding/hex"
	"errors"
	"io"
	"math"

	"server/pkg/apperr"
)

const envelopeFrameOverhead = 4 + 12 + 16

// ValidateEnvelope 只做结构校验：magic、版本、分块上限与帧长度。
// 它不持有密钥，无法验证明文哈希或密文认证标签。
func ValidateEnvelope(reader io.Reader) (int64, error) {
	header := make([]byte, EnvelopeHeaderSize)
	if _, err := io.ReadFull(reader, header); err != nil {
		return 0, apperr.ErrInvalidArgument
	}
	chunkSize, err := validateEnvelopeHeader(header, "", false)
	if err != nil {
		return 0, err
	}

	total := int64(EnvelopeHeaderSize)
	frameHeader := make([]byte, 4)
	for {
		n, err := io.ReadFull(reader, frameHeader)
		if errors.Is(err, io.EOF) && n == 0 {
			return total, nil
		}
		if err != nil {
			return 0, apperr.ErrInvalidArgument
		}
		plainLength := binary.LittleEndian.Uint32(frameHeader)
		if plainLength == 0 || plainLength > chunkSize {
			return 0, apperr.ErrInvalidArgument
		}
		frameSize := int64(4+12) + int64(plainLength) + 16
		if _, err := io.CopyN(io.Discard, reader, frameSize-4); err != nil {
			return 0, apperr.ErrInvalidArgument
		}
		total += frameSize
	}
}

// EnvelopeValidatingReader 在字节流经过时校验完整信封结构，供 staged Put
// 单遍读取；结构错误以 apperr.ErrInvalidArgument 返回，由存储层中止写入。
type EnvelopeValidatingReader struct {
	reader         io.Reader
	expectedSHA256 string
	expectedSize   int64
	consumed       int64
	header         []byte
	headerFilled   int
	chunkSize      uint32
	frameHeader    [4]byte
	frameFilled    int
	frameRemaining int64
	err            error
}

func NewEnvelopeValidatingReader(
	reader io.Reader, expectedSHA256 string, expectedSize int64,
) *EnvelopeValidatingReader {
	return &EnvelopeValidatingReader{
		reader:         reader,
		expectedSHA256: expectedSHA256,
		expectedSize:   expectedSize,
		header:         make([]byte, EnvelopeHeaderSize),
	}
}

func (r *EnvelopeValidatingReader) Read(p []byte) (int, error) {
	if r.err != nil {
		return 0, r.err
	}
	n, err := r.reader.Read(p)
	if n > 0 {
		r.consumed += int64(n)
		if feedErr := r.feed(p[:n]); feedErr != nil {
			r.err = feedErr
			return 0, feedErr
		}
		if r.expectedSize >= 0 && r.consumed == r.expectedSize {
			if finishErr := r.finish(); finishErr != nil {
				r.err = finishErr
				return 0, finishErr
			}
		}
	}
	if errors.Is(err, io.EOF) {
		if finishErr := r.finish(); finishErr != nil {
			r.err = finishErr
			return 0, finishErr
		}
	}
	return n, err
}

func (r *EnvelopeValidatingReader) feed(data []byte) error {
	for len(data) > 0 {
		if r.headerFilled < EnvelopeHeaderSize {
			count := min(EnvelopeHeaderSize-r.headerFilled, len(data))
			copy(r.header[r.headerFilled:], data[:count])
			r.headerFilled += count
			data = data[count:]
			if r.headerFilled == EnvelopeHeaderSize {
				chunkSize, err := validateEnvelopeHeader(r.header, r.expectedSHA256, true)
				if err != nil {
					return err
				}
				r.chunkSize = chunkSize
			}
			continue
		}
		if r.frameRemaining > 0 {
			count := min(int(r.frameRemaining), len(data))
			r.frameRemaining -= int64(count)
			data = data[count:]
			continue
		}
		count := min(4-r.frameFilled, len(data))
		copy(r.frameHeader[r.frameFilled:], data[:count])
		r.frameFilled += count
		data = data[count:]
		if r.frameFilled == 4 {
			plainLength := binary.LittleEndian.Uint32(r.frameHeader[:])
			if plainLength == 0 || plainLength > r.chunkSize {
				return apperr.ErrInvalidArgument
			}
			r.frameRemaining = int64(4+12) + int64(plainLength) + 16 - 4
			r.frameFilled = 0
		}
	}
	return nil
}

func (r *EnvelopeValidatingReader) finish() error {
	if r.expectedSize >= 0 && r.consumed != r.expectedSize {
		return apperr.ErrInvalidArgument
	}
	if r.headerFilled != EnvelopeHeaderSize || r.frameFilled != 0 || r.frameRemaining != 0 {
		return apperr.ErrInvalidArgument
	}
	return nil
}

// ValidateEnvelopeHeader 校验 41 字节信封头，用于直连上传后的提交校验。
// expectedSHA256 非空时 MUST 与头中的明文 SHA-256 完全一致；直连模式要求规范 64 KiB 帧。
func ValidateEnvelopeHeader(header []byte, expectedSHA256 string) (uint32, error) {
	return validateEnvelopeHeader(header, expectedSHA256, true)
}

func validateEnvelopeHeader(header []byte, expectedSHA256 string, canonical bool) (uint32, error) {
	if len(header) < EnvelopeHeaderSize ||
		string(header[0:4]) != EnvelopeMagic ||
		header[4] != EnvelopeVersion {
		return 0, apperr.ErrInvalidArgument
	}
	chunkSize := binary.LittleEndian.Uint32(header[5:9])
	if canonical {
		if chunkSize != CanonicalEnvelopeChunkBytes {
			return 0, apperr.ErrInvalidArgument
		}
	} else if chunkSize == 0 || chunkSize > MaxEnvelopeChunkBytes {
		return 0, apperr.ErrInvalidArgument
	}
	if expectedSHA256 != "" && hex.EncodeToString(header[9:41]) != expectedSHA256 {
		return 0, apperr.ErrInvalidArgument
	}
	return chunkSize, nil
}

// CanonicalCiphertextSize 计算规范 64 KiB 帧信封的密文总字节数。
func CanonicalCiphertextSize(plaintextSize int64) (int64, error) {
	if plaintextSize < 0 || plaintextSize > math.MaxInt64-(CanonicalEnvelopeChunkBytes-1) {
		return 0, apperr.ErrInvalidArgument
	}
	frames := (plaintextSize + CanonicalEnvelopeChunkBytes - 1) / CanonicalEnvelopeChunkBytes
	if frames > math.MaxInt64/envelopeFrameOverhead {
		return 0, apperr.ErrInvalidArgument
	}
	overhead := frames * envelopeFrameOverhead
	if plaintextSize > math.MaxInt64-EnvelopeHeaderSize-overhead {
		return 0, apperr.ErrInvalidArgument
	}
	return int64(EnvelopeHeaderSize) + plaintextSize + overhead, nil
}
