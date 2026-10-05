//! AppKit integration: links from other apps, reopening the app, and native dialogs.

use super::UserEvent;
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, Bool, ClassBuilder, NSObject, Sel};
use objc2::{msg_send, sel, ClassType, MainThreadMarker};
use objc2_app_kit::{
    NSAlert, NSAlertFirstButtonReturn, NSApplication, NSApplicationDidFinishLaunchingNotification,
    NSApplicationLaunchIsDefaultLaunchKey,
};
use objc2_foundation::{NSArray, NSNotification, NSNotificationCenter, NSNumber, NSString, NSURL};
use std::sync::OnceLock;
use winit::event_loop::EventLoopProxy;

static EVENT_PROXY: OnceLock<EventLoopProxy<UserEvent>> = OnceLock::new();

fn send(event: UserEvent) {
    if let Some(proxy) = EVENT_PROXY.get() {
        let _ = proxy.send_event(event);
    }
}

unsafe extern "C-unwind" fn application_open_urls(
    _delegate: *mut AnyObject,
    _selector: Sel,
    _application: *mut AnyObject,
    urls: *mut NSArray<NSURL>,
) {
    let Some(urls) = (unsafe { urls.as_ref() }) else {
        return;
    };
    let urls = urls
        .iter()
        .filter_map(|url| url.absoluteString())
        .map(|value| value.to_string())
        .collect::<Vec<_>>();
    if !urls.is_empty() {
        send(UserEvent::OpenUrls(urls));
    }
}

// Opening the app from Finder, Spotlight, or Launchpad while it is already running.
unsafe extern "C-unwind" fn application_should_handle_reopen(
    _delegate: *mut AnyObject,
    _selector: Sel,
    _application: *mut AnyObject,
    _has_visible_windows: Bool,
) -> Bool {
    send(UserEvent::OpenedByUser);
    Bool::YES
}

// macOS also launches the app to open links when it is the default browser. Only a
// default launch, one the user started, should bring a hidden menu bar icon back.
unsafe extern "C-unwind" fn did_finish_launching(
    _observer: *mut AnyObject,
    _selector: Sel,
    notification: *mut NSNotification,
) {
    let user_launch = unsafe { notification.as_ref() }
        .and_then(|notification| notification.userInfo())
        .and_then(|info| info.objectForKey(unsafe { NSApplicationLaunchIsDefaultLaunchKey }))
        .and_then(|value| value.downcast::<NSNumber>().ok())
        .is_some_and(|value| value.boolValue());
    if user_launch {
        send(UserEvent::OpenedByUser);
    }
}

/// Installs the handlers before the event loop starts, so the launch itself is observed.
pub fn install(proxy: EventLoopProxy<UserEvent>) {
    let mtm = MainThreadMarker::new().expect("the event loop must run on the main thread");
    EVENT_PROXY
        .set(proxy)
        .expect("the macOS handlers must only be installed once");

    let application = NSApplication::sharedApplication(mtm);
    let delegate: Retained<AnyObject> = unsafe { msg_send![&application, delegate] };
    let mut builder = ClassBuilder::new(c"ProfileLinkRouterApplicationDelegate", delegate.class())
        .expect("the application delegate class must only be registered once");
    unsafe {
        builder.add_method(
            sel!(application:openURLs:),
            application_open_urls as unsafe extern "C-unwind" fn(_, _, _, _),
        );
        builder.add_method(
            sel!(applicationShouldHandleReopen:hasVisibleWindows:),
            application_should_handle_reopen as unsafe extern "C-unwind" fn(_, _, _, _) -> _,
        );
        AnyObject::set_class(&delegate, builder.register());
    }

    let mut observer = ClassBuilder::new(c"ProfileLinkRouterLaunchObserver", NSObject::class())
        .expect("the launch observer class must only be registered once");
    unsafe {
        observer.add_method(
            sel!(applicationDidFinishLaunching:),
            did_finish_launching as unsafe extern "C-unwind" fn(_, _, _),
        );
    }
    let observer: Retained<AnyObject> = unsafe { msg_send![observer.register(), new] };
    unsafe {
        NSNotificationCenter::defaultCenter().addObserver_selector_name_object(
            &observer,
            sel!(applicationDidFinishLaunching:),
            Some(NSApplicationDidFinishLaunchingNotification),
            None,
        );
    }
    // The notification center does not retain observers; keep it for the app's lifetime.
    std::mem::forget(observer);
}

fn activate() -> Option<Retained<NSApplication>> {
    let application = NSApplication::sharedApplication(MainThreadMarker::new()?);
    #[allow(deprecated)]
    application.activateIgnoringOtherApps(true);
    Some(application)
}

/// Shows a modal alert and returns the index of the chosen button.
pub fn alert(title: &str, message: &str, buttons: &[&str]) -> Option<usize> {
    let mtm = MainThreadMarker::new()?;
    activate()?;
    let alert = NSAlert::new(mtm);
    alert.setMessageText(&NSString::from_str(title));
    alert.setInformativeText(&NSString::from_str(message));
    for button in buttons {
        alert.addButtonWithTitle(&NSString::from_str(button));
    }
    usize::try_from(alert.runModal() - NSAlertFirstButtonReturn).ok()
}

pub fn show_about() {
    if let Some(application) = activate() {
        application.orderFrontStandardAboutPanel(None);
    }
}
