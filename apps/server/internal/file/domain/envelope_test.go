package domain

import (
	"bytes"
	"encoding/binary"
	"encoding/hex"
	"io"
	"testing"

	"server/pkg/apperr"
	serverpb "server/pkg/gen/server"
)

func testEnvelope(chunks ...[]byte) []byte {
	header := make([]byte, EnvelopeHeaderSize)
	copy(header[0:4], EnvelopeMagic)
	header[4] = EnvelopeVersion
	binary.LittleEndian.PutUint32(header[5:9], 64*1024)
	for index := 9; index < EnvelopeHeaderSize; index++ {
		header[index] = 1
	}
	output := append([]byte{}, header...)
	for _, chunk := range chunks {
		frame := make([]byte, 4+12+len(chunk)+16)
		binary.LittleEndian.PutUint32(frame[0:4], uint32(len(chunk)))
		output = append(output, frame...)
	}
	return output
}

func TestEnvelopeValidatingReader(t *testing.T) {
	data := testEnvelope([]byte("hello"), []byte("world"))
	sha := hex.EncodeToString(data[9:41])
	reader := NewEnvelopeValidatingReader(bytes.NewReader(data), sha, int64(len(data)))
	var output bytes.Buffer
	buffer := make([]byte, 7)
	for {
		n, err := reader.Read(buffer)
		output.Write(buffer[:n])
		if err != nil {
			break
		}
	}
	if output.Len() != len(data) {
		t.Fatalf("copied %d bytes, want %d", output.Len(), len(data))
	}
	if !bytes.Equal(output.Bytes(), data) {
		t.Fatal("validating reader changed the stream")
	}

	truncated := data[:len(data)-1]
	bad := NewEnvelopeValidatingReader(bytes.NewReader(truncated), sha, int64(len(truncated)))
	if _, err := io.ReadAll(bad); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_INVALID_ARGUMENT) {
		t.Fatalf("truncated err = %v, want invalid", err)
	}
	if _, err := io.ReadAll(NewEnvelopeValidatingReader(
		bytes.NewReader(truncated), sha, int64(len(data)),
	)); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_INVALID_ARGUMENT) {
		t.Fatalf("size-mismatch err = %v, want invalid", err)
	}
	if _, err := io.ReadAll(NewEnvelopeValidatingReader(
		bytes.NewReader(nil), sha, 0,
	)); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_INVALID_ARGUMENT) {
		t.Fatalf("empty stream err = %v, want invalid", err)
	}
	oneFrame := testEnvelope([]byte("hello"))
	frameHash := hex.EncodeToString(oneFrame[9:41])
	frameSize := int64(4 + 12 + len("hello") + 16)
	if _, err := io.ReadAll(NewEnvelopeValidatingReader(
		bytes.NewReader(oneFrame), frameHash, int64(len(oneFrame))-frameSize,
	)); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_INVALID_ARGUMENT) {
		t.Fatalf("data beyond expected size err = %v, want invalid", err)
	}
}

func TestValidateEnvelopeHeader(t *testing.T) {
	data := testEnvelope()
	sha256 := hex.EncodeToString(data[9:41])
	chunkSize, err := ValidateEnvelopeHeader(data[:EnvelopeHeaderSize], sha256)
	if err != nil || chunkSize != CanonicalEnvelopeChunkBytes {
		t.Fatalf("valid header: chunk=%d err=%v", chunkSize, err)
	}
	if _, err := ValidateEnvelopeHeader(data[:EnvelopeHeaderSize], "f"+sha256[1:]); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_INVALID_ARGUMENT) {
		t.Fatalf("sha mismatch err = %v", err)
	}
	if _, err := ValidateEnvelopeHeader(data[:20], sha256); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_INVALID_ARGUMENT) {
		t.Fatalf("truncated err = %v", err)
	}
	for name, mutate := range map[string]func([]byte){
		"magic":   func(header []byte) { header[0] = 'X' },
		"version": func(header []byte) { header[4] = 9 },
		"chunk": func(header []byte) {
			binary.LittleEndian.PutUint32(header[5:9], 128*1024)
		},
	} {
		header := append([]byte{}, data[:EnvelopeHeaderSize]...)
		mutate(header)
		if _, err := ValidateEnvelopeHeader(header, sha256); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_INVALID_ARGUMENT) {
			t.Fatalf("%s err = %v", name, err)
		}
	}
}

func TestCanonicalCiphertextSize(t *testing.T) {
	cases := map[int64]int64{
		0:                               EnvelopeHeaderSize,
		CanonicalEnvelopeChunkBytes:     EnvelopeHeaderSize + CanonicalEnvelopeChunkBytes + envelopeFrameOverhead,
		CanonicalEnvelopeChunkBytes + 1: EnvelopeHeaderSize + CanonicalEnvelopeChunkBytes + 1 + envelopeFrameOverhead*2,
		300_000:                         EnvelopeHeaderSize + 300_000 + envelopeFrameOverhead*5,
	}
	for plaintext, want := range cases {
		got, err := CanonicalCiphertextSize(plaintext)
		if err != nil || got != want {
			t.Fatalf("size %d: got=%d want=%d err=%v", plaintext, got, want, err)
		}
	}
	if _, err := CanonicalCiphertextSize(-1); !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_INVALID_ARGUMENT) {
		t.Fatalf("negative err = %v", err)
	}
}

func TestValidateEnvelope(t *testing.T) {
	cases := map[string]struct {
		data  []byte
		valid bool
	}{
		"empty":            {testEnvelope(), true},
		"one frame":        {testEnvelope([]byte("hello")), true},
		"multiple frames":  {testEnvelope([]byte("hello"), bytes.Repeat([]byte{1}, 100)), true},
		"plaintext":        {[]byte("plain text, not an envelope"), false},
		"truncated header": {testEnvelope()[:20], false},
		"bad magic": {func() []byte {
			data := testEnvelope()
			data[0] = 'X'
			return data
		}(), false},
		"bad version": {func() []byte {
			data := testEnvelope()
			data[4] = 9
			return data
		}(), false},
		"zero chunk": {func() []byte {
			data := testEnvelope()
			binary.LittleEndian.PutUint32(data[5:9], 0)
			return data
		}(), false},
		"truncated frame": {testEnvelope([]byte("hello"))[:EnvelopeHeaderSize+10], false},
		"zero frame": {func() []byte {
			data := testEnvelope()
			frame := make([]byte, 4+12+16)
			return append(data, frame...)
		}(), false},
	}
	for name, test := range cases {
		size, err := ValidateEnvelope(bytes.NewReader(test.data))
		if test.valid {
			if err != nil {
				t.Fatalf("%s: unexpected error %v", name, err)
			}
			if size != int64(len(test.data)) {
				t.Fatalf("%s: size = %d, want %d", name, size, len(test.data))
			}
		} else if !apperr.Is(err, serverpb.ServerErrorCode_SERVER_ERROR_CODE_INVALID_ARGUMENT) {
			t.Fatalf("%s: err = %v, want invalid", name, err)
		}
	}
}
