package com.tianli.flipchess;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

/**
 * 军旗翻翻看AI陪练 · Android 壳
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
        // 全屏无标题栏：隐藏 Activity 默认标题栏与系统状态栏，游戏占满可见区域
        requestWindowFeature(Window.FEATURE_NO_TITLE);
        getWindow().setFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN,
                WindowManager.LayoutParams.FLAG_FULLSCREEN);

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
        // 已隐藏 Activity 标题栏并启用全屏，页面无需再预留标题栏安全边距
        String url = "file:///android_asset/index.html?native=1";
        if (getIntent() != null && getIntent().getBooleanExtra("debug", false)) {
            url += "&debug=1";
        }
        web.loadUrl(url);
    }

    @Override
    protected void onPause() {
        super.onPause();
        // 进程被系统回收前再落一次盘（与页面 pagehide/visibilitychange 双保险）
        if (web != null) {
            try {
                web.evaluateJavascript("window.TLApp && TLApp.saveGame()", null);
            } catch (Throwable ignored) {
            }
        }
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
