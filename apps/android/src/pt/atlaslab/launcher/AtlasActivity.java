package pt.atlaslab.launcher;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.webkit.CookieManager;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;

public final class AtlasActivity extends Activity {
    private static final String ATLAS_HOST = "atlas-portfolio-lab.onrender.com";
    private static final String PORTFOLIO = "https://" + ATLAS_HOST + "/portfolio";
    private static final int PICK_FILE = 1;
    private WebView web;
    private ProgressBar progress;
    private LinearLayout connectionError;
    private ValueCallback<Uri[]> fileResult;
    private String failedPage;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        FrameLayout root = new FrameLayout(this);
        web = new WebView(this);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
        web.setWebViewClient(new AtlasNavigation());
        web.setWebChromeClient(new AtlasChrome());
        root.addView(web, new FrameLayout.LayoutParams(-1, -1));

        progress = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        progress.setContentDescription("A carregar o Atlas");
        root.addView(progress, new FrameLayout.LayoutParams(-1, dp(4), Gravity.TOP));

        connectionError = new LinearLayout(this);
        connectionError.setOrientation(LinearLayout.VERTICAL);
        connectionError.setGravity(Gravity.CENTER_HORIZONTAL);
        connectionError.setPadding(dp(24), dp(24), dp(24), dp(24));
        TextView message = new TextView(this);
        message.setText("O Atlas não conseguiu estabelecer ligação.");
        message.setGravity(Gravity.CENTER);
        connectionError.addView(message);
        Button retry = new Button(this);
        retry.setText("Tentar novamente");
        retry.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View view) {
                web.loadUrl(failedPage == null ? PORTFOLIO : failedPage);
            }
        });
        connectionError.addView(retry);
        connectionError.setVisibility(View.GONE);
        root.addView(connectionError, new FrameLayout.LayoutParams(-1, -2, Gravity.CENTER));
        if (Build.VERSION.SDK_INT >= 30) {
            root.setOnApplyWindowInsetsListener(new View.OnApplyWindowInsetsListener() {
                @Override
                public WindowInsets onApplyWindowInsets(View view, WindowInsets insets) {
                    Insets safeArea = insets.getInsets(WindowInsets.Type.systemBars()
                        | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                    view.setPadding(safeArea.left, safeArea.top, safeArea.right, safeArea.bottom);
                    return insets;
                }
            });
        }
        setContentView(root);
        if (savedInstanceState == null || web.restoreState(savedInstanceState) == null) {
            web.loadUrl(PORTFOLIO);
        }
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private static boolean isAtlas(Uri url) {
        return "https".equals(url.getScheme()) && ATLAS_HOST.equals(url.getHost())
            && url.getUserInfo() == null && (url.getPort() == -1 || url.getPort() == 443);
    }

    private final class AtlasNavigation extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri url = request.getUrl();
            if (isAtlas(url)) return false;
            if (request.isForMainFrame() && request.hasGesture() && "https".equals(url.getScheme())) {
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, url));
                } catch (ActivityNotFoundException error) {
                    Toast.makeText(AtlasActivity.this, "Não foi possível abrir o link.", Toast.LENGTH_SHORT).show();
                }
            }
            return true;
        }

        @Override
        public void onPageStarted(WebView view, String url, android.graphics.Bitmap icon) {
            failedPage = null;
            connectionError.setVisibility(View.GONE);
            view.setVisibility(View.VISIBLE);
            progress.setVisibility(View.VISIBLE);
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (!request.isForMainFrame() || !isAtlas(request.getUrl())) return;
            failedPage = request.getUrl().toString();
            view.setVisibility(View.INVISIBLE);
            progress.setVisibility(View.GONE);
            connectionError.setVisibility(View.VISIBLE);
        }
    }

    private final class AtlasChrome extends WebChromeClient {
        @Override
        public void onProgressChanged(WebView view, int value) {
            progress.setProgress(value);
            progress.setVisibility(value == 100 || failedPage != null ? View.GONE : View.VISIBLE);
        }

        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (view.getUrl() == null || !isAtlas(Uri.parse(view.getUrl()))) return false;
            if (fileResult != null) fileResult.onReceiveValue(null);
            fileResult = callback;
            try {
                Intent picker = params.createIntent();
                picker.setAction(Intent.ACTION_OPEN_DOCUMENT);
                picker.addCategory(Intent.CATEGORY_OPENABLE);
                startActivityForResult(picker, PICK_FILE);
            } catch (ActivityNotFoundException error) {
                fileResult.onReceiveValue(null);
                fileResult = null;
            }
            return true;
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != PICK_FILE || fileResult == null) return;
        Uri[] files = WebChromeClient.FileChooserParams.parseResult(resultCode, data);
        if (files != null) {
            for (Uri file : files) {
                if (!"content".equals(file.getScheme())) {
                    files = null;
                    break;
                }
            }
        }
        fileResult.onReceiveValue(files);
        fileResult = null;
    }

    @Override
    public void onBackPressed() {
        if (web.canGoBack()) web.goBack();
        else super.onBackPressed();
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        web.saveState(outState);
        super.onSaveInstanceState(outState);
    }

    @Override
    protected void onPause() {
        CookieManager.getInstance().flush();
        web.onPause();
        super.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
    }

    @Override
    protected void onDestroy() {
        if (fileResult != null) fileResult.onReceiveValue(null);
        ((FrameLayout) web.getParent()).removeView(web);
        web.destroy();
        super.onDestroy();
    }
}
