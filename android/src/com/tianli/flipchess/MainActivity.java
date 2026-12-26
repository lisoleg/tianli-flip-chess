package com.tianli.flipchess;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.Window;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

/**
 * 天梨翻翻看 · Android 壳
 *
 * 游戏本体是自包含单文件（assets/index.html），WebView 本地加载，无网络请求、无权限。
 * 游戏使用 5 列 × 12 行棋盘，屏幕较窄时按视口宽度等比缩放（viewport meta + 宽度自适应）。
 */
public class MainActivity extends Activity {

    private WebView web;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(true);
        s.setAllowFileAccessFromFileURLs(true);
        s.setAllowUniversalAccessFromFileURLs(true);
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(true);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setMediaPlaybackRequiresUserGesture(false);
        // 兼容国产 ROM / 第三方虚拟机（华为、卓易通等）：
        // ① 关闭系统字体缩放，避免“显示大小/字体大小”调大后文本溢出、版面错位；
        s.setTextZoom(100);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            // ② 关闭 WebView 强制深色：部分 ROM 会把浅色界面整体反色。
            //    setForceDarkAllowed 在新 SDK 里已被移除，故用反射调用，老系统上找不到方法时忽略。
            try {
                WebSettings.class.getMethod("setForceDarkAllowed", boolean.class)
                        .invoke(s, Boolean.FALSE);
            } catch (Throwable ignored) {
            }
        }
        if (Build.VERSION.SDK_INT >= 33) {
            // ③ 关闭算法深色（Android 13+）
            s.setAlgorithmicDarkeningAllowed(false);
        }

        // ④ 让 WebView 避开系统状态栏 / 第三方容器标题栏 / 底部手势条，
        //    不再按整屏 bounds 排版（否则顶部 AI 栏被盖住、底部存量条被裁掉）。
        //    Android 15+ 默认强制 edge-to-edge，用反射显式退出，兼容旧 SDK 编译。
        try {
            Window.class.getMethod("setDecorFitsSystemWindows", boolean.class)
                    .invoke(getWindow(), Boolean.TRUE);
        } catch (Throwable ignored) {
        }

        // API < 35 无 setDecorFitsSystemWindows：直接把系统栏高度作为 WebView 内边距，
        // 保证任何 ROM / 第三方容器下页面都不会画到状态栏、标题栏或手势条底下。
        web.setOnApplyWindowInsetsListener((v, insets) -> {
            v.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
                    insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            return insets.consumeSystemWindowInsets();
        });

        web.setWebViewClient(new WebViewClient());
        web.setBackgroundColor(0xFF101216);
        web.setFitsSystemWindows(true);
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.KITKAT) {
            WebView.setWebContentsDebuggingEnabled(true);
        }

        setContentView(web);
        String url = "file:///android_asset/index.html";
        if (getIntent() != null && getIntent().getBooleanExtra("debug", false)) {
            url += "?debug=1";
        }
        web.loadUrl(url);
    }

    @Override
    public void onBackPressed() {
        if (web != null && web.canGoBack()) {
            web.goBack();
            return;
        }
        super.onBackPressed();
    }
}
