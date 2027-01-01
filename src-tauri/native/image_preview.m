#import <Foundation/Foundation.h>
#import <ImageIO/ImageIO.h>
#import <QuickLookThumbnailing/QuickLookThumbnailing.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#include <stdbool.h>

// Image I/O also registers PDF. Keep documents in their own viewer.
bool book_image_extension(CFStringRef ext) {
    @autoreleasepool {
        static NSSet<NSString *> *extensions;
        static dispatch_once_t once;
        dispatch_once(&once, ^{
            NSMutableSet *all = [NSMutableSet set];
            NSArray *identifiers = CFBridgingRelease(CGImageSourceCopyTypeIdentifiers());
            for (NSString *identifier in identifiers) {
                UTType *type = [UTType typeWithIdentifier:identifier];
                if ([type conformsToType:UTTypePDF]) continue;
                for (NSString *tag in type.tags[UTTagClassFilenameExtension]) {
                    [all addObject:tag.lowercaseString];
                }
            }
            extensions = [all copy];
        });
        NSString *suffix = (__bridge NSString *)ext;
        if ([extensions containsObject:suffix]) return true;
        // Also admit image types registered by installed Quick Look providers.
        return [[UTType typeWithFilenameExtension:suffix] conformsToType:UTTypeImage];
    }
}

// Probe just the header for files downloaded without a useful extension.
bool book_image_header(CFDataRef header) {
    CGImageSourceRef source = CGImageSourceCreateIncremental(NULL);
    if (!source) return false;
    CGImageSourceUpdateData(source, header, false);
    CFStringRef type = CGImageSourceGetType(source);
    bool recognized = type && !CFEqual(type, CFSTR("com.adobe.pdf"));
    CFRelease(source);
    return recognized;
}

static NSData *pngData(CGImageRef image) {
    if (!image) return nil;
    NSMutableData *data = [NSMutableData data];
    CGImageDestinationRef destination = CGImageDestinationCreateWithData(
        (__bridge CFMutableDataRef)data, CFSTR("public.png"), 1, NULL);
    if (!destination) return nil;
    CGImageDestinationAddImage(destination, image, NULL);
    bool ok = CGImageDestinationFinalize(destination);
    CFRelease(destination);
    return ok ? data : nil;
}

// Called on a blocking worker. The returned data follows the CF Create Rule.
CFDataRef book_create_image_preview(CFURLRef file) {
    @autoreleasepool {
        const CGFloat maxSide = 4096;
        CGImageSourceRef source = CGImageSourceCreateWithURL(file, NULL);
        if (source) {
            NSDictionary *options = @{
                (__bridge NSString *)kCGImageSourceCreateThumbnailFromImageAlways: @YES,
                (__bridge NSString *)kCGImageSourceCreateThumbnailWithTransform: @YES,
                (__bridge NSString *)kCGImageSourceThumbnailMaxPixelSize: @(maxSide)
            };
            CGImageRef image = CGImageSourceCreateThumbnailAtIndex(source,
                CGImageSourceGetPrimaryImageIndex(source), (__bridge CFDictionaryRef)options);
            CFRelease(source);
            if (image) {
                NSData *data = pngData(image);
                CGImageRelease(image);
                if (data) return CFBridgingRetain(data);
            }
        }
        QLThumbnailGenerationRequest *request = [[QLThumbnailGenerationRequest alloc]
            initWithFileAtURL:(__bridge NSURL *)file size:CGSizeMake(maxSide, maxSide) scale:1
            representationTypes:QLThumbnailGenerationRequestRepresentationTypeThumbnail];
        QLThumbnailGenerator *generator = QLThumbnailGenerator.sharedGenerator;
        dispatch_semaphore_t finished = dispatch_semaphore_create(0);
        __block NSData *result = nil;
        [generator generateBestRepresentationForRequest:request completionHandler:
            ^(QLThumbnailRepresentation *thumbnail, NSError *error) {
                if (!error && thumbnail.type == QLThumbnailRepresentationTypeThumbnail) result = pngData(thumbnail.CGImage);
                dispatch_semaphore_signal(finished);
            }];
        if (dispatch_semaphore_wait(finished, dispatch_time(DISPATCH_TIME_NOW, 15 * NSEC_PER_SEC))) {
            [generator cancelRequest:request];
            return NULL;
        }
        return CFBridgingRetain(result);
    }
}
