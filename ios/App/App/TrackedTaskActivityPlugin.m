#import <Capacitor/Capacitor.h>

CAP_PLUGIN(TrackedTaskActivityPlugin, "TrackedTaskActivity",
    CAP_PLUGIN_METHOD(sync, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(stop, CAPPluginReturnPromise);
)