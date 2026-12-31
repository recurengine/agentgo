#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

@interface RelayZstdCodec : NSObject

+ (nullable NSData *)compressData:(NSData *)data
                            error:(NSError **)error;
+ (nullable NSData *)decompressData:(NSData *)data
                           maxBytes:(NSUInteger)maxBytes
                              error:(NSError **)error;

@end

NS_ASSUME_NONNULL_END
