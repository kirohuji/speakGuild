package lourd.manyu.app;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;

import com.alipay.sdk.app.PayTask;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.Map;
import java.util.concurrent.atomic.AtomicBoolean;

@CapacitorPlugin(name = "Alipay")
public class AlipayPlugin extends Plugin {
    private static final String ALIPAY_PACKAGE = "com.eg.android.AlipayGphone";
    private final AtomicBoolean paymentInProgress = new AtomicBoolean();

    private boolean isAlipayInstalled() {
        try {
            getContext().getPackageManager().getApplicationInfo(ALIPAY_PACKAGE, 0);
            return true;
        } catch (PackageManager.NameNotFoundException ignored) {
            return false;
        }
    }

    @PluginMethod
    public void isInstalled(PluginCall call) {
        call.resolve(new JSObject().put("installed", isAlipayInstalled()));
    }

    @PluginMethod
    public void pay(PluginCall call) {
        String orderInfo = call.getString("orderInfo");
        if (orderInfo == null || orderInfo.trim().isEmpty() || !isAlipayInstalled()) {
            call.reject("Alipay or the payment order is unavailable");
            return;
        }
        if (!paymentInProgress.compareAndSet(false, true)) {
            call.reject("An Alipay payment is already in progress");
            return;
        }

        new Thread(() -> {
            try {
                Map<String, String> result = new PayTask(getActivity()).payV2(orderInfo, true);
                call.resolve(new JSObject().put("resultStatus", result.get("resultStatus")));
            } catch (RuntimeException error) {
                call.reject("Unable to start Alipay");
            } finally {
                paymentInProgress.set(false);
            }
        }, "alipay-payment").start();
    }

    @PluginMethod
    public void openWebCheckout(PluginCall call) {
        Uri url = Uri.parse(call.getString("url", ""));
        if (!"https".equals(url.getScheme()) || url.getHost() == null || isAlipayInstalled()) {
            call.reject("Alipay web checkout is unavailable");
            return;
        }

        getActivity().runOnUiThread(() -> {
            try {
                Intent intent = new Intent(Intent.ACTION_VIEW, url);
                intent.addCategory(Intent.CATEGORY_BROWSABLE);
                getActivity().startActivity(intent);
                call.resolve();
            } catch (ActivityNotFoundException | SecurityException error) {
                call.reject("Unable to open Alipay web checkout");
            }
        });
    }
}
