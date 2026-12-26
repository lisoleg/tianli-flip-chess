package com.tianli.flipchess;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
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

        web.setWebViewClient(new WebViewClient());
        web.setBackgroundColor(0xFF101216);
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.KITKAT) {
            WebView.setWebContentsDebuggingEnabled(true);
        }

        setContentView(web);
        // 卓易通等兼容容器的标题栏/手势条浮在 WebView 上且不上报 WindowInsets，
        // 由页面按 ?native=1 预留安全边距，避免原生 insets 与页面边距重复叠加。
        String url = "file:///android_asset/index.html?native=1";
        if (getIntent() != null && getIntent().getBooleanExtra("debug", false)) {
            url += "&debug=1";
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
