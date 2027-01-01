#import <Foundation/Foundation.h>

// Caller owns the returned UTF-8 error, if any.
char *book_trash(const char *path) {
    @autoreleasepool {
        NSFileManager *manager = NSFileManager.defaultManager;
        NSURL *url = [NSURL fileURLWithFileSystemRepresentation:path isDirectory:NO relativeToURL:nil];
        NSError *error = nil;
        if ([manager trashItemAtURL:url resultingItemURL:nil error:&error]) return NULL;
        return strdup(error.localizedDescription.UTF8String ?: "无法移到废纸篓");
    }
}

#import <AppKit/AppKit.h>

bool book_copy_url(const char *path) {
    @autoreleasepool {
        NSURL *url = [NSURL fileURLWithPath:[NSString stringWithUTF8String:path]];
        NSPasteboard *board = NSPasteboard.generalPasteboard;
        [board clearContents];
        return [board writeObjects:@[url]];
    }
}
