#import <AppKit/AppKit.h>
int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if(argc != 2)return 1;
        NSURL *output = [NSURL fileURLWithPath:[NSString stringWithUTF8String:argv[1]] isDirectory:YES];
        [[NSFileManager defaultManager] createDirectoryAtURL:output withIntermediateDirectories:YES attributes:nil error:NULL];
        NSColor *navy = [NSColor colorWithSRGBRed:0.075 green:0.24 blue:0.41 alpha:1];
        NSArray *names = @[@"icon_16x16.png",@"icon_16x16@2x.png",@"icon_32x32.png",@"icon_32x32@2x.png",@"icon_128x128.png",@"icon_128x128@2x.png",@"icon_256x256.png",@"icon_256x256@2x.png",@"icon_512x512.png",@"icon_512x512@2x.png"];
        NSArray *sizes = @[@16,@32,@32,@64,@128,@256,@256,@512,@512,@1024];
        for(NSUInteger index=0;index<names.count;index++){
            NSInteger size = [sizes[index] integerValue];
            NSBitmapImageRep *bitmap = [[NSBitmapImageRep alloc] initWithBitmapDataPlanes:NULL pixelsWide:size pixelsHigh:size bitsPerSample:8 samplesPerPixel:4 hasAlpha:YES isPlanar:NO colorSpaceName:NSDeviceRGBColorSpace bytesPerRow:0 bitsPerPixel:0];
            [NSGraphicsContext saveGraphicsState];
            [NSGraphicsContext setCurrentContext:[NSGraphicsContext graphicsContextWithBitmapImageRep:bitmap]];
            NSAffineTransform *transform = [NSAffineTransform transform];[transform scaleBy:(CGFloat)size/1024];[transform concat];
            // Use the workbench's open-book mark. Inset the tile for the macOS Dock.
            NSBezierPath *tile=[NSBezierPath bezierPathWithRoundedRect:NSMakeRect(100,100,824,824) xRadius:185 yRadius:185];
            [NSGraphicsContext saveGraphicsState];
            NSShadow *shadow=[NSShadow new];
            shadow.shadowOffset=NSMakeSize(0,-12);shadow.shadowBlurRadius=24;
            shadow.shadowColor=[NSColor colorWithWhite:0 alpha:0.26];[shadow set];
            [navy setFill];[tile fill];
            [NSGraphicsContext restoreGraphicsState];
            NSColor *light=[NSColor colorWithSRGBRed:0.19 green:0.43 blue:0.65 alpha:1];
            [[[NSGradient alloc] initWithStartingColor:light endingColor:navy] drawInBezierPath:tile angle:-90];
            [NSColor.whiteColor setStroke];
            NSBezierPath *book=[NSBezierPath bezierPath];
            [book moveToPoint:NSMakePoint(512,284)];
            [book curveToPoint:NSMakePoint(394,337) controlPoint1:NSMakePoint(491,315) controlPoint2:NSMakePoint(452,337)];
            [book lineToPoint:NSMakePoint(278,337)];
            [book curveToPoint:NSMakePoint(241,374) controlPoint1:NSMakePoint(255,337) controlPoint2:NSMakePoint(241,351)];
            [book lineToPoint:NSMakePoint(241,688)];
            [book curveToPoint:NSMakePoint(278,725) controlPoint1:NSMakePoint(241,711) controlPoint2:NSMakePoint(255,725)];
            [book lineToPoint:NSMakePoint(394,725)];
            [book curveToPoint:NSMakePoint(512,662) controlPoint1:NSMakePoint(451,725) controlPoint2:NSMakePoint(491,701)];
            book.lineWidth=size<=32?57:46;
            book.lineJoinStyle=NSLineJoinStyleRound;book.lineCapStyle=NSLineCapStyleRound;
            [book stroke];
            NSAffineTransform *mirror=[NSAffineTransform transform];
            [mirror translateXBy:1024 yBy:0];[mirror scaleXBy:-1 yBy:1];
            [book transformUsingAffineTransform:mirror];[book stroke];
            [book removeAllPoints];[book moveToPoint:NSMakePoint(512,662)];[book lineToPoint:NSMakePoint(512,284)];[book stroke];
            [NSGraphicsContext restoreGraphicsState];
            NSData *data = [bitmap representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
            if(![data writeToURL:[output URLByAppendingPathComponent:names[index]] atomically:YES])return 2;
        }
    }
    return 0;
}
