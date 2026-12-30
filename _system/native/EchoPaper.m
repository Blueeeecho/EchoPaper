#import <AppKit/AppKit.h>
#include <limits.h>
#include <sys/stat.h>

static NSString * const RecentWorkspacesKey = @"EchoPaperRecentWorkspaces";
static NSString * const PreviousBookmarkKey = @"EchoPaperWorkspaceAccess";

@interface EchoPaperApp : NSObject <NSApplicationDelegate, NSMenuItemValidation, NSWindowDelegate, NSOpenSavePanelDelegate>
@property(nonatomic,strong) NSWindow *window;
@property(nonatomic,strong) NSTextField *status;
@property(nonatomic,strong) NSTextField *address;
@property(nonatomic,strong) NSButton *openButton;
@property(nonatomic,strong) NSButton *selectButton;
@property(nonatomic,strong) NSButton *createButton;
@property(nonatomic,strong) NSButton *restoreButton;
@property(nonatomic,strong) NSButton *finderButton;
@property(nonatomic,strong) NSProgressIndicator *progress;
@property(nonatomic,strong) NSURL *workspaceURL;
@property(nonatomic,strong) NSURL *workbenchURL;
@property(nonatomic,strong) NSURL *accessURL;
@property(nonatomic,strong) NSURL *pendingAccessURL;
@property(nonatomic,strong) NSURL *initialWorkspaceURL;
@property(nonatomic,strong) NSTask *startup;
@property(nonatomic,strong) NSTask *migration;
@property(nonatomic,strong) NSMenu *recentMenu;
@property(nonatomic) BOOL openingBrowser;
@property(nonatomic) BOOL migrationFlow;
@end

@implementation EchoPaperApp

- (NSURL *)programURL {
    return [NSBundle.mainBundle.resourceURL URLByAppendingPathComponent:@"workbench" isDirectory:YES];
}

- (BOOL)isLegacyWorkspace {
    if (!self.workspaceURL) return NO;
    NSURL *marker = [self.workspaceURL URLByAppendingPathComponent:@".echopaper/workspace.json"];
    struct stat info;
    return lstat(marker.fileSystemRepresentation, &info) != 0 && errno == ENOENT;
}

- (NSDictionary *)readMarker:(NSURL *)marker {
    struct stat info;
    if (lstat(marker.fileSystemRepresentation, &info) != 0 || !S_ISREG(info.st_mode) || info.st_size > 8192) return nil;
    NSData *data = [NSData dataWithContentsOfURL:marker];
    id value = data ? [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL] : nil;
    return [value isKindOfClass:NSDictionary.class] ? value : nil;
}

- (NSString *)topicInParentWorkspace:(NSURL *)directory {
    struct stat info;
    NSURL *metadata = [directory URLByAppendingPathComponent:@".echopaper" isDirectory:YES];
    if (lstat(directory.fileSystemRepresentation, &info) != 0 || !S_ISDIR(info.st_mode) ||
        lstat(metadata.fileSystemRepresentation, &info) != 0 || !S_ISDIR(info.st_mode)) return nil;
    NSDictionary *project = [self readMarker:[metadata URLByAppendingPathComponent:@"project.json"]];
    NSString *topic = project[@"topicId"];
    if (![project[@"schemaVersion"] isEqual:@1] || ![topic isKindOfClass:NSString.class] ||
        [topic rangeOfString:@"\\A[A-Za-z0-9][A-Za-z0-9._-]{0,79}\\z" options:NSRegularExpressionSearch].location == NSNotFound) return nil;
    NSURL *parent = [directory URLByDeletingLastPathComponent];
    NSURL *workspace = [parent URLByAppendingPathComponent:@".echopaper/workspace.json"];
    NSDictionary *manifest = [self readMarker:workspace];
    NSString *workspaceId = manifest[@"workspaceId"];
    if (![manifest[@"schemaVersion"] isEqual:@2] || ![workspaceId isKindOfClass:NSString.class] ||
        ![[NSUUID alloc] initWithUUIDString:workspaceId]) return nil;
    return topic;
}

- (NSArray<NSDictionary *> *)recentWorkspaces {
    return [NSUserDefaults.standardUserDefaults arrayForKey:RecentWorkspacesKey] ?: @[];
}

- (NSURL *)workspaceFromRecord:(NSDictionary *)record {
    NSData *bookmark = record[@"bookmark"];
    if (bookmark) {
        NSURL *url = [NSURL URLByResolvingBookmarkData:bookmark
                                              options:NSURLBookmarkResolutionWithSecurityScope | NSURLBookmarkResolutionWithoutUI | NSURLBookmarkResolutionWithoutMounting
                                        relativeToURL:nil bookmarkDataIsStale:NULL error:NULL];
        if (url) return url;
    }
    NSString *path = record[@"path"];
    return [path hasPrefix:@"/"] ? [NSURL fileURLWithPath:path isDirectory:YES] : nil;
}

- (NSURL *)workspaceAtLaunch {
    NSDictionary *recent = self.recentWorkspaces.firstObject;
    if (recent) return [self workspaceFromRecord:recent];
    NSString *legacy = [NSBundle.mainBundle objectForInfoDictionaryKey:@"EchoPaperWorkspaceRoot"];
    NSData *bookmark = [NSUserDefaults.standardUserDefaults dataForKey:PreviousBookmarkKey];
    return [self workspaceFromRecord:@{@"path": legacy ?: @"", @"bookmark": bookmark ?: [NSData data]}];
}

- (void)rememberWorkspace:(NSURL *)url accessURL:(NSURL *)accessURL {
    NSData *bookmark = [accessURL bookmarkDataWithOptions:NSURLBookmarkCreationWithSecurityScope
                           includingResourceValuesForKeys:nil relativeToURL:nil error:NULL];
    NSMutableDictionary *record = [NSMutableDictionary dictionaryWithObject:url.path forKey:@"path"];
    if (bookmark) record[@"bookmark"] = bookmark;
    NSMutableArray *recent = [NSMutableArray arrayWithObject:record];
    for (NSDictionary *entry in self.recentWorkspaces) {
        if (![entry[@"path"] isEqual:url.path] && ![entry[@"path"] isEqual:accessURL.path] && recent.count < 6) {
            [recent addObject:entry];
        }
    }
    [NSUserDefaults.standardUserDefaults setObject:recent forKey:RecentWorkspacesKey];
    [self populateRecentMenu];
}

- (void)applicationDidFinishLaunching:(NSNotification *)notification {
    [self buildMenus];
    [self buildWindow];
    self.initialWorkspaceURL = [self workspaceAtLaunch];
    if (self.initialWorkspaceURL) [self startWorkspace:self.initialWorkspaceURL create:NO restore:NO];
    else [self showLauncher];
}

- (NSButton *)button:(NSString *)title action:(SEL)action {
    NSButton *button = [NSButton buttonWithTitle:title target:self action:action];
    button.bezelStyle = NSBezelStyleRounded;
    return button;
}

- (void)buildWindow {
    self.window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 536, 322)
         styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskMiniaturizable
         backing:NSBackingStoreBuffered defer:NO];
    self.window.title = @"EchoPaper 工作台";
    self.window.delegate = self;
    self.window.titleVisibility = NSWindowTitleHidden;
    self.window.titlebarAppearsTransparent = YES;
    self.window.releasedWhenClosed = NO;

    NSColor *blue = [NSColor colorWithRed:32.0/255 green:77.0/255 blue:121.0/255 alpha:1];
    NSImageView *icon = [[NSImageView alloc] initWithFrame:NSZeroRect];
    icon.image = NSApp.applicationIconImage;
    icon.imageScaling = NSImageScaleProportionallyUpOrDown;
    [NSLayoutConstraint activateConstraints:@[[icon.widthAnchor constraintEqualToConstant:78], [icon.heightAnchor constraintEqualToConstant:78]]];
    NSTextField *title = [NSTextField labelWithString:@"EchoPaper"];
    title.font = [NSFont systemFontOfSize:25 weight:NSFontWeightSemibold];
    title.textColor = blue;

    self.status = [NSTextField wrappingLabelWithString:@"新建工作区，或打开已有工作区。"];
    self.status.alignment = NSTextAlignmentCenter;
    self.status.maximumNumberOfLines = 3;
    self.status.font = [NSFont systemFontOfSize:13];
    self.address = [NSTextField labelWithString:@""];
    self.address.alignment = NSTextAlignmentCenter;
    self.address.lineBreakMode = NSLineBreakByTruncatingMiddle;
    self.address.textColor = NSColor.secondaryLabelColor;
    self.address.selectable = YES;

    self.progress = [NSProgressIndicator new];
    self.progress.style = NSProgressIndicatorStyleSpinning;
    self.progress.controlSize = NSControlSizeSmall;
    self.progress.displayedWhenStopped = NO;
    self.openButton = [self button:@"打开工作台" action:@selector(openInBrowser:)];
    self.openButton.keyEquivalent = @"\r";
    self.openButton.bezelColor = blue;
    self.selectButton = [self button:@"打开已有工作区…" action:@selector(selectWorkspace:)];
    self.createButton = [self button:@"新建工作区…" action:@selector(createWorkspace:)];
    self.restoreButton = [self button:@"从备份恢复…" action:@selector(restoreWorkspace:)];
    self.finderButton = [self button:@"在访达中显示工作区" action:@selector(revealWorkspace:)];
    NSStackView *buttons = [NSStackView stackViewWithViews:@[self.openButton, self.selectButton, self.createButton]];
    NSStackView *options = [NSStackView stackViewWithViews:@[self.restoreButton, self.finderButton]];
    buttons.spacing = 9;
    options.spacing = 9;
    NSStackView *stack = [NSStackView stackViewWithViews:@[icon, title, self.status, self.address, buttons, options, self.progress]];
    stack.orientation = NSUserInterfaceLayoutOrientationVertical;
    stack.alignment = NSLayoutAttributeCenterX;
    stack.spacing = 10;
    stack.translatesAutoresizingMaskIntoConstraints = NO;
    NSView *view = self.window.contentView;
    [view addSubview:stack];
    [NSLayoutConstraint activateConstraints:@[
        [stack.centerXAnchor constraintEqualToAnchor:view.centerXAnchor],
        [stack.centerYAnchor constraintEqualToAnchor:view.centerYAnchor],
        [stack.leadingAnchor constraintGreaterThanOrEqualToAnchor:view.leadingAnchor constant:20],
        [self.status.widthAnchor constraintLessThanOrEqualToConstant:464],
        [self.address.widthAnchor constraintLessThanOrEqualToConstant:464],
    ]];
    [self refreshButtons];
    [self.window center];
}

// On a normal reopen the browser gets the first visible window. Keep the
// launcher available through the Dock and present it for user decisions.
- (void)showLauncher {
    if (self.window.miniaturized) [self.window deminiaturize:nil];
    [self.window makeKeyAndOrderFront:nil];
    [NSApp activateIgnoringOtherApps:YES];
}

- (NSMenu *)menu:(NSString *)title on:(NSMenu *)main {
    NSMenuItem *item = [main addItemWithTitle:title action:nil keyEquivalent:@""];
    item.submenu = [[NSMenu alloc] initWithTitle:title];
    return item.submenu;
}

- (void)item:(NSMenu *)menu title:(NSString *)title action:(SEL)action key:(NSString *)key target:(id)target {
    [menu addItemWithTitle:title action:action keyEquivalent:key].target = target;
}

- (void)buildMenus {
    NSMenu *main = [NSMenu new];
    NSMenu *application = [self menu:@"EchoPaper" on:main];
    [self item:application title:@"关于 EchoPaper" action:@selector(orderFrontStandardAboutPanel:) key:@"" target:NSApp];
    [application addItem:NSMenuItem.separatorItem];
    [self item:application title:@"隐藏 EchoPaper" action:@selector(hide:) key:@"h" target:NSApp];
    [self item:application title:@"退出 EchoPaper" action:@selector(terminate:) key:@"q" target:NSApp];

    NSMenu *file = [self menu:@"文件" on:main];
    [self item:file title:@"新建工作区…" action:@selector(createWorkspace:) key:@"n" target:self];
    [self item:file title:@"打开或切换工作区…" action:@selector(selectWorkspace:) key:@"o" target:self];
    [self item:file title:@"从备份恢复…" action:@selector(restoreWorkspace:) key:@"" target:self];
    [self item:file title:@"迁移旧工作区…" action:@selector(migrateWorkspace:) key:@"" target:self];
    self.recentMenu = [self menu:@"最近使用的工作区" on:file];
    [self populateRecentMenu];
    [file addItem:NSMenuItem.separatorItem];
    [self item:file title:@"打开工作台" action:@selector(openInBrowser:) key:@"" target:self];
    [self item:file title:@"在访达中显示工作区" action:@selector(revealWorkspace:) key:@"" target:self];
    [self item:file title:@"打开插件文件夹" action:@selector(openPluginFolder:) key:@"" target:self];
    [self item:file title:@"重新检查服务" action:@selector(reload:) key:@"r" target:self];
    [file addItem:NSMenuItem.separatorItem];
    [self item:file title:@"关闭窗口" action:@selector(performClose:) key:@"w" target:nil];
    NSMenu *windows = [self menu:@"窗口" on:main];
    [self item:windows title:@"最小化" action:@selector(performMiniaturize:) key:@"m" target:nil];
    NSApp.windowsMenu = windows;
    NSMenu *help = [self menu:@"帮助" on:main];
    [self item:help title:@"EchoPaper 使用说明" action:@selector(openReadme:) key:@"" target:self];
    [self item:help title:@"查看运行日志" action:@selector(openLogs:) key:@"" target:self];
    NSApp.helpMenu = help;
    NSApp.mainMenu = main;
}

- (void)populateRecentMenu {
    [self.recentMenu removeAllItems];
    for (NSDictionary *record in self.recentWorkspaces) {
        NSString *path = record[@"path"];
        if (![path hasPrefix:@"/"]) continue;
        NSMenuItem *item = [self.recentMenu addItemWithTitle:[path stringByAbbreviatingWithTildeInPath]
                                                    action:@selector(openRecent:) keyEquivalent:@""];
        item.target = self;
        item.representedObject = record;
    }
}

- (void)refreshButtons {
    BOOL active = self.startup == nil && !self.migrationFlow;
    self.openButton.enabled = active && self.workspaceURL != nil;
    self.selectButton.enabled = active;
    self.createButton.enabled = active;
    self.restoreButton.enabled = active;
    self.finderButton.enabled = self.workspaceURL != nil;
    self.selectButton.title = self.workspaceURL ? @"切换工作区…" : @"打开已有工作区…";
}

- (BOOL)validateMenuItem:(NSMenuItem *)item {
    SEL action = item.action;
    if (action == @selector(revealWorkspace:) || action == @selector(openLogs:)) return self.workspaceURL != nil;
    if (action == @selector(openPluginFolder:)) return [self pluginFolder] != nil;
    if (action == @selector(migrateWorkspace:)) return !self.startup && !self.openingBrowser &&
        !self.window.attachedSheet && !self.migrationFlow && [self isLegacyWorkspace];
    if (action == @selector(openInBrowser:) || action == @selector(reload:)) {
        return !self.startup && !self.migrationFlow && !self.window.attachedSheet && (self.workspaceURL || self.initialWorkspaceURL);
    }
    return !self.startup && !self.migrationFlow && !self.window.attachedSheet;
}

- (void)selectWorkspace:(id)sender { [self chooseWorkspaceForCreation:NO restore:NO]; }
- (void)createWorkspace:(id)sender { [self chooseWorkspaceForCreation:YES restore:NO]; }
- (void)restoreWorkspace:(id)sender { [self chooseWorkspaceForCreation:YES restore:YES]; }

- (void)chooseWorkspaceForCreation:(BOOL)create restore:(BOOL)restore {
    if (self.startup || self.migrationFlow || self.window.attachedSheet) return;
    [self showLauncher];
    NSOpenPanel *panel = [NSOpenPanel openPanel];
    panel.title = create ? @"新建 EchoPaper 工作区" : @"打开 EchoPaper 工作区";
    panel.message = create ? @"请选择一个空文件夹，也可以在此新建文件夹。" : @"请选择 EchoPaper 工作区或其中一个科研项目的文件夹。";
    panel.prompt = create ? @"新建工作区" : @"打开工作区";
    panel.canChooseFiles = NO;
    panel.canChooseDirectories = YES;
    panel.canCreateDirectories = create;
    panel.allowsMultipleSelection = NO;
    if (restore) {
        panel.title = @"从 EchoPaper 备份恢复";
        panel.message = @"请选择空文件夹作为新布局备份的恢复位置。恢复旧布局备份时，请先打开旧工作区，再在网页选择「备份与恢复」。";
        panel.prompt = @"进入备份与恢复";
    }
    NSURL *current = self.workspaceURL ?: self.initialWorkspaceURL;
    panel.directoryURL = [current URLByDeletingLastPathComponent];
    [panel beginSheetModalForWindow:self.window completionHandler:^(NSModalResponse response) {
        if (response == NSModalResponseOK && panel.URL) {
            NSURL *chosen = panel.URL;
            NSString *topic = create ? nil : [self topicInParentWorkspace:chosen];
            [self startWorkspace:topic ? [chosen URLByDeletingLastPathComponent] : chosen create:create restore:restore topic:topic];
        }
    }];
}

- (void)openRecent:(NSMenuItem *)item {
    NSURL *url = [self workspaceFromRecord:item.representedObject];
    if (url) [self startWorkspace:url create:NO restore:NO];
}

- (void)finishMigration {
    self.migrationFlow = NO;
    [self.progress stopAnimation:nil];
    self.status.stringValue = @"本地工作台已就绪";
    self.status.toolTip = nil;
    [self refreshButtons];
}

- (void)migrationFailed:(NSString *)message {
    [self finishMigration];
    self.status.stringValue = @"迁移失败，仍可使用原工作区。";
    self.status.toolTip = message;
    NSAlert *alert = [NSAlert new];
    alert.alertStyle = NSAlertStyleWarning;
    alert.messageText = @"无法完成迁移";
    alert.informativeText = message.length > 900 ? [message substringToIndex:900] : message;
    [alert addButtonWithTitle:@"返回原工作区"];
    [alert beginSheetModalForWindow:self.window completionHandler:nil];
}

- (void)migrateWorkspace:(id)sender {
    if (self.startup || self.openingBrowser || self.window.attachedSheet || self.migrationFlow || ![self isLegacyWorkspace]) return;
    [self showLauncher];
    self.migrationFlow = YES;
    [self runMigrationFrom:self.workspaceURL to:nil fingerprint:nil];
}

- (void)confirmMigration:(NSDictionary *)plan from:(NSURL *)source {
    NSString *fingerprint = plan[@"fingerprint"];
    if (![fingerprint isKindOfClass:NSString.class] ||
        [fingerprint rangeOfString:@"\\A[a-f0-9]{64}\\z" options:NSRegularExpressionSearch].location == NSNotFound) {
        [self migrationFailed:@"迁移工具没有返回可用于核对的预览。"];
        return;
    }
    [self.progress stopAnimation:nil];
    self.status.stringValue = @"请核对迁移预览";
    NSUInteger standalone = [plan[@"standalone"] isKindOfClass:NSArray.class] ? [plan[@"standalone"] count] : 0;
    NSUInteger topics = [plan[@"topics"] unsignedIntegerValue];
    NSString *size = [NSByteCountFormatter stringFromByteCount:[plan[@"bytes"] longLongValue] countStyle:NSByteCountFormatterCountStyleFile];
    NSAlert *alert = [NSAlert new];
    alert.messageText = @"迁移预览";
    alert.informativeText = [NSString stringWithFormat:
        @"新工作区有 %lu 个项目（%lu 个原课题，%lu 篇未归属论文各建一个项目）。将复制 %@ 篇论文、%@ 个编译目标、%@ 个文件（%@）。\n\n"
         "多项目共用资料 %@ 条，缺失资料 %@ 条，外部连接来源 %@ 个。\n\n"
         "原工作区和服务保留。在继续前，请保存工作并关闭旧工作区的编辑页面，等待后台任务完成。迁移目标必须是尚未创建的新目录。",
        (unsigned long)(topics + standalone), (unsigned long)topics, (unsigned long)standalone,
        plan[@"papers"], plan[@"targets"], plan[@"files"], size, plan[@"sharedResources"], plan[@"missing"], plan[@"external"]];
    [alert addButtonWithTitle:@"同意并选择目标…"];
    [alert addButtonWithTitle:@"取消"];
    [alert beginSheetModalForWindow:self.window completionHandler:^(NSModalResponse response) {
        if (response != NSAlertFirstButtonReturn) {
            [self finishMigration];
            return;
        }
        NSSavePanel *panel = [NSSavePanel savePanel];
        panel.title = @"选择新工作区的位置";
        panel.message = @"请输入一个新文件夹名。迁移完成后会打开该文件夹。";
        panel.nameFieldStringValue = [source.lastPathComponent stringByAppendingString:@"（迁移）"];
        panel.directoryURL = [source URLByDeletingLastPathComponent];
        panel.canCreateDirectories = NO;
        panel.prompt = @"复制并打开";
        panel.delegate = self;
        [panel beginSheetModalForWindow:self.window completionHandler:^(NSModalResponse selection) {
            if (selection == NSModalResponseOK && panel.URL) {
                [self runMigrationFrom:source to:panel.URL fingerprint:fingerprint];
            } else {
                [self finishMigration];
            }
        }];
    }];
}

- (BOOL)isNewPath:(NSURL *)url {
    struct stat info;
    return lstat(url.fileSystemRepresentation, &info) != 0 && errno == ENOENT;
}

- (BOOL)panel:(id)sender validateURL:(NSURL *)url error:(NSError **)error {
    if ([self isNewPath:url]) return YES;
    if (error) *error = [NSError errorWithDomain:@"EchoPaperMigration" code:1 userInfo:@{
        NSLocalizedDescriptionKey: @"请选择尚未创建的新文件夹。EchoPaper 不会覆盖已存在的项目。"
    }];
    return NO;
}

- (void)runMigrationFrom:(NSURL *)source to:(NSURL *)destination fingerprint:(NSString *)fingerprint {
    NSURL *system = [self.programURL URLByAppendingPathComponent:@"_system" isDirectory:YES];
    NSURL *node = [self.programURL URLByAppendingPathComponent:@"tools/node/bin/node"];
    NSString *relativeScript = @"scripts/migrate-workspace.mts";
    NSFileManager *manager = NSFileManager.defaultManager;
    if (![manager isExecutableFileAtPath:node.path] || ![manager isReadableFileAtPath:[system URLByAppendingPathComponent:relativeScript].path]) {
        [self migrationFailed:@"应用内缺少迁移工具，请更新 EchoPaper。"];
        return;
    }
    if (destination && ![self isNewPath:destination]) {
        [self migrationFailed:@"目标位置已存在或无法访问，请重新选择尚未创建的目录。"];
        return;
    }
    self.status.stringValue = destination ? @"正在复制并校验新工作区，请保持启动器打开…" : @"正在核对旧工作区…";
    [self.progress startAnimation:nil];
    [self refreshButtons];
    NSMutableArray *args = [NSMutableArray arrayWithArray:@[@"--no-warnings", @"--import", @"tsx", relativeScript, @"--from", source.path]];
    if (destination) {
        NSURL *parent = [destination URLByDeletingLastPathComponent];
        char resolved[PATH_MAX];
        if (!realpath(parent.fileSystemRepresentation, resolved)) {
            [self migrationFailed:@"无法访问所选目标的上级目录。"];
            return;
        }
        NSString *canonicalPath = [manager stringWithFileSystemRepresentation:resolved length:strlen(resolved)];
        [args addObjectsFromArray:@[@"--to", [canonicalPath stringByAppendingPathComponent:destination.lastPathComponent],
                                    @"--expected-fingerprint", fingerprint]];
    }
    NSString *outputPath = [NSTemporaryDirectory() stringByAppendingPathComponent:
                            [NSString stringWithFormat:@"EchoPaper-migration-%@.log", NSUUID.UUID.UUIDString]];
    [manager createFileAtPath:outputPath contents:nil attributes:@{NSFilePosixPermissions:@0600}];
    NSFileHandle *output = [NSFileHandle fileHandleForWritingAtPath:outputPath];
    if (!output) {
        [self migrationFailed:@"无法创建临时迁移日志。"];
        return;
    }
    BOOL scoped = [destination startAccessingSecurityScopedResource];
    NSTask *task = [NSTask new];
    task.executableURL = node;
    task.currentDirectoryURL = system;
    task.arguments = args;
    task.environment = [self programEnvironment];
    task.standardOutput = output;
    task.standardError = output;
    task.terminationHandler = ^(NSTask *finished) {
        [output closeFile];
        NSData *data = [NSData dataWithContentsOfFile:outputPath];
        [manager removeItemAtPath:outputPath error:NULL];
        dispatch_async(dispatch_get_main_queue(), ^{
            self.migration = nil;
            if (finished.terminationStatus != 0) {
                NSString *errorText = data ? [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] : nil;
                NSRange detail = [errorText rangeOfString:@"Error: "];
                if (detail.length) {
                    NSString *tail = [errorText substringFromIndex:NSMaxRange(detail)];
                    errorText = [tail componentsSeparatedByCharactersInSet:NSCharacterSet.newlineCharacterSet].firstObject;
                }
                [self migrationFailed:errorText.length ? errorText : @"迁移工具没有完成操作。"];
            } else if (destination) {
                [self finishMigration];
                [self startWorkspace:destination create:NO restore:NO];
            } else {
                id plan = data ? [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL] : nil;
                if ([plan isKindOfClass:NSDictionary.class]) [self confirmMigration:plan from:source];
                else [self migrationFailed:@"无法读取迁移预览。"];
            }
            if (scoped) [destination stopAccessingSecurityScopedResource];
        });
    };
    self.migration = task;
    NSError *error;
    if (![task launchAndReturnError:&error]) {
        self.migration = nil;
        if (scoped) [destination stopAccessingSecurityScopedResource];
        [output closeFile];
        [manager removeItemAtPath:outputPath error:NULL];
        [self migrationFailed:error.localizedDescription];
    }
}

- (void)startWorkspace:(NSURL *)candidate create:(BOOL)create restore:(BOOL)restore {
    [self startWorkspace:candidate create:create restore:restore topic:nil];
}

- (void)startWorkspace:(NSURL *)candidate create:(BOOL)create restore:(BOOL)restore topic:(NSString *)topic {
    if (!candidate || self.startup || self.migrationFlow || self.openingBrowser) return;
    NSURL *program = self.programURL;
    NSURL *node = [program URLByAppendingPathComponent:@"tools/node/bin/node"];
    NSURL *controller = [program URLByAppendingPathComponent:@"_system/scripts/control.mjs"];
    NSFileManager *manager = NSFileManager.defaultManager;
    if (![manager isExecutableFileAtPath:node.path] || ![manager isReadableFileAtPath:controller.path]) {
        [self showFailure:@"应用的运行组件缺失，请重新安装 EchoPaper。"];
        return;
    }
    if ([candidate startAccessingSecurityScopedResource]) self.pendingAccessURL = candidate;
    self.status.stringValue = [NSString stringWithFormat:@"正在打开「%@」…", candidate.lastPathComponent];
    [self.progress startAnimation:nil];

    NSMutableArray *args = [NSMutableArray arrayWithArray:@[controller.path, @"start", @"--workspace", candidate.path, @"--plugin", @"--no-open", @"--json"]];
    if (create) [args addObject:@"--create-workspace"];
    NSTask *task = [NSTask new];
    task.executableURL = node;
    task.arguments = args;
    task.currentDirectoryURL = program;
    task.environment = [self programEnvironment];
    NSString *outputPath = [NSTemporaryDirectory() stringByAppendingPathComponent:
                            [NSString stringWithFormat:@"EchoPaper-%@.log", NSUUID.UUID.UUIDString]];
    [manager createFileAtPath:outputPath contents:nil attributes:@{NSFilePosixPermissions:@0600}];
    NSFileHandle *output = [NSFileHandle fileHandleForWritingAtPath:outputPath];
    if (!output) {
        [self showFailure:@"无法创建启动日志，请检查系统临时目录。"];
        return;
    }
    task.standardOutput = output;
    task.standardError = output;
    task.terminationHandler = ^(NSTask *finished) {
        [output closeFile];
        NSData *data = [NSData dataWithContentsOfFile:outputPath];
        [manager removeItemAtPath:outputPath error:NULL];
        dispatch_async(dispatch_get_main_queue(), ^{
            if (self.startup != finished) return;
            self.startup = nil;
            [self completeStartup:data exitStatus:finished.terminationStatus candidate:candidate restore:restore topic:topic];
        });
    };
    self.startup = task;
    [self refreshButtons];
    NSError *failure;
    if (![task launchAndReturnError:&failure]) {
        self.startup = nil;
        [output closeFile];
        [manager removeItemAtPath:outputPath error:NULL];
        [self showFailure:failure.localizedDescription];
        return;
    }
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 45 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
        if (self.startup == task) {
            self.startup = nil;
            if (task.running) [task terminate];
            [self showFailure:@"服务未在 45 秒内就绪。请重试或选择其他工作区。"];
        }
    });
}

- (NSDictionary *)programEnvironment {
    NSMutableDictionary *environment = [NSProcessInfo.processInfo.environment mutableCopy];
    environment[@"PATH"] = @"/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin";
    [environment removeObjectForKey:@"NODE_OPTIONS"];
    [environment removeObjectForKey:@"NODE_PATH"];
    return environment;
}

- (void)completeStartup:(NSData *)data exitStatus:(int)status candidate:(NSURL *)candidate restore:(BOOL)restore topic:(NSString *)topic {
    NSDictionary *result = data && status == 0 ? [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL] : nil;
    NSNumber *port = [result isKindOfClass:NSDictionary.class] ? result[@"port"] : nil;
    NSString *root = port ? result[@"workspaceRoot"] : nil;
    if (![port isKindOfClass:NSNumber.class] || port.integerValue < 4173 || port.integerValue > 4203 ||
        ![root isKindOfClass:NSString.class] || ![root hasPrefix:@"/"]) {
        NSString *message = data ? [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] : nil;
        [self showFailure:status == 0 ? @"未收到有效的本地工作台地址。" : message];
        return;
    }
    [self.accessURL stopAccessingSecurityScopedResource];
    self.accessURL = self.pendingAccessURL;
    self.pendingAccessURL = nil;
    self.workspaceURL = [NSURL fileURLWithPath:root isDirectory:YES];
    NSString *route = restore ? @"&restore=1#/home" : (topic ? [@"#/topics?topic=" stringByAppendingString:topic] : @"");
    self.workbenchURL = [NSURL URLWithString:[NSString stringWithFormat:@"http://127.0.0.1:%ld/?plugin=1%@",
                                              (long)port.integerValue, route]];
    [self rememberWorkspace:self.workspaceURL accessURL:candidate];
    self.status.stringValue = @"本地工作台已就绪";
    self.status.toolTip = nil;
    self.address.stringValue = [root stringByAbbreviatingWithTildeInPath];
    self.address.toolTip = root;
    [self.progress stopAnimation:nil];
    [self refreshButtons];
    [self presentWorkbench];
}

- (void)showFailure:(NSString *)message {
    [self showLauncher];
    [self.pendingAccessURL stopAccessingSecurityScopedResource];
    self.pendingAccessURL = nil;
    [self.progress stopAnimation:nil];
    NSString *detail = [message stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
    if (!detail.length) detail = @"请检查工作区目录是否可访问。";
    self.status.stringValue = [NSString stringWithFormat:@"打开失败。%@",
                               detail.length > 180 ? [detail substringToIndex:180] : detail];
    self.status.toolTip = detail;
    if (!self.workspaceURL && self.initialWorkspaceURL) {
        self.address.stringValue = [self.initialWorkspaceURL.path stringByAbbreviatingWithTildeInPath];
    }
    [self refreshButtons];
}

- (void)presentWorkbench {
    if (!self.workbenchURL || self.openingBrowser) return;
    self.openingBrowser = YES;
    NSWorkspaceOpenConfiguration *configuration = [NSWorkspaceOpenConfiguration configuration];
    configuration.activates = YES;
    [[NSWorkspace sharedWorkspace] openURL:self.workbenchURL configuration:configuration
                         completionHandler:^(NSRunningApplication *browser, NSError *error) {
        dispatch_async(dispatch_get_main_queue(), ^{
            self.openingBrowser = NO;
            if (error) {
                self.status.stringValue = @"服务已运行，请在浏览器打开以下地址。";
                self.address.stringValue = self.workbenchURL.absoluteString;
                [self showLauncher];
            }
        });
    }];
}

- (void)reload:(id)sender { [self startWorkspace:self.accessURL ?: self.workspaceURL ?: self.initialWorkspaceURL create:NO restore:NO]; }
- (void)openInBrowser:(id)sender { [self reload:sender]; }
- (void)revealWorkspace:(id)sender {
    if (self.workspaceURL) [[NSWorkspace sharedWorkspace] activateFileViewerSelectingURLs:@[self.workspaceURL]];
}
- (NSURL *)pluginFolder {
    NSURL *folder = [self.programURL URLByAppendingPathComponent:@"plugin" isDirectory:YES];
    BOOL directory = NO;
    return [NSFileManager.defaultManager fileExistsAtPath:folder.path isDirectory:&directory] && directory ? folder : nil;
}
- (void)openPluginFolder:(id)sender {
    NSURL *folder = [self pluginFolder];
    if (folder) [[NSWorkspace sharedWorkspace] openURL:folder];
}
- (void)openReadme:(id)sender {
    [[NSWorkspace sharedWorkspace] openURL:[NSBundle.mainBundle URLForResource:@"Launcher" withExtension:@"md"]];
}
- (void)openLogs:(id)sender {
    NSURL *internal = [self.workspaceURL URLByAppendingPathComponent:@".echopaper" isDirectory:YES];
    BOOL modern = [NSFileManager.defaultManager fileExistsAtPath:[internal URLByAppendingPathComponent:@"workspace.json"].path];
    NSURL *directory = [(modern ? internal : self.workspaceURL) URLByAppendingPathComponent:@"_system/runtime" isDirectory:YES];
    if (directory) [[NSWorkspace sharedWorkspace] openURL:directory];
}

- (BOOL)applicationShouldTerminateAfterLastWindowClosed:(NSApplication *)sender { return YES; }
- (BOOL)windowShouldClose:(NSWindow *)window { return !self.migrationFlow; }
- (NSApplicationTerminateReply)applicationShouldTerminate:(NSApplication *)app {
    return self.migrationFlow ? NSTerminateCancel : NSTerminateNow;
}
- (BOOL)applicationShouldHandleReopen:(NSApplication *)sender hasVisibleWindows:(BOOL)visible {
    [self showLauncher];
    return YES;
}

- (void)applicationWillTerminate:(NSNotification *)notification {
    if (self.startup.running) [self.startup terminate];
    [self.pendingAccessURL stopAccessingSecurityScopedResource];
    [self.accessURL stopAccessingSecurityScopedResource];
}

@end

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        NSApplication *application = NSApplication.sharedApplication;
        static EchoPaperApp *delegate;
        delegate = [EchoPaperApp new];
        application.delegate = delegate;
        [application setActivationPolicy:NSApplicationActivationPolicyRegular];
        [application run];
    }
    return 0;
}
