package local.landrop;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.DownloadManager;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.text.InputType;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.webkit.CookieManager;
import android.webkit.DownloadListener;
import android.webkit.JsPromptResult;
import android.webkit.JsResult;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.Toast;

import java.net.URLDecoder;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 「局域网快传」手机客户端：一个包住本机 LAN Drop 网页应用的 WebView 壳。
 * - 默认地址 http://192.168.1.100:8787（可在连不上时改地址并记住）
 * - 网页里的文件选择 → 系统文件选择器（支持多选）
 * - 网页里点「下载」→ 交给系统 DownloadManager 存到 下载/LanDrop/
 * - 网页里的确认弹窗 → 原生对话框
 */
public final class MainActivity extends Activity {

    private static final String DEFAULT_ORIGIN = "http://192.168.1.100:8787";
    private static final int DEFAULT_PORT = 8787;
    private static final int REQ_PICK_FILES = 1001;
    private static final int COLOR_BG = Color.rgb(9, 13, 24);
    private static final String PREFS = "settings";
    private static final String KEY_ORIGIN = "origin";

    private WebView web;
    private SharedPreferences prefs;
    private String origin;
    private ValueCallback<Uri[]> pendingFileCallback;
    private AlertDialog addressDialog;
    private AlertDialog errorDialog;
    private long lastBackAt = 0L;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        Window window = getWindow();
        window.setStatusBarColor(COLOR_BG);
        window.setNavigationBarColor(COLOR_BG);

        prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        origin = prefs.getString(KEY_ORIGIN, DEFAULT_ORIGIN);

        web = new WebView(this);
        web.setBackgroundColor(COLOR_BG);
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(true);
        s.setMediaPlaybackRequiresUserGesture(true);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(true);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setJavaScriptCanOpenWindowsAutomatically(false);

        CookieManager cookies = CookieManager.getInstance();
        cookies.setAcceptCookie(true);
        cookies.setAcceptThirdPartyCookies(web, false);

        setContentView(web);
        attachClients();
        load(origin + "/");
    }

    // ---------------------------------------------------------------- clients

    private void attachClients() {
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request == null ? null : request.getUrl();
                if (uri == null) return true;
                if (isSameServer(uri)) return false;
                openExternal(uri);
                return true;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                CookieManager.getInstance().flush();
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request != null && request.isForMainFrame()) {
                    showConnectError();
                }
            }
        });

        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> filePathCallback,
                                             FileChooserParams fileChooserParams) {
                if (pendingFileCallback != null) pendingFileCallback.onReceiveValue(null);
                pendingFileCallback = filePathCallback;
                pickFiles();
                return true;
            }

            @Override
            public boolean onJsAlert(WebView view, String url, String message, final JsResult result) {
                if (isFinishing()) {
                    result.cancel();
                    return true;
                }
                new AlertDialog.Builder(MainActivity.this)
                        .setMessage(message)
                        .setPositiveButton("确定", (d, w) -> result.confirm())
                        .setOnCancelListener(d -> result.cancel())
                        .show();
                return true;
            }

            @Override
            public boolean onJsConfirm(WebView view, String url, String message, final JsResult result) {
                if (isFinishing()) {
                    result.cancel();
                    return true;
                }
                new AlertDialog.Builder(MainActivity.this)
                        .setMessage(message)
                        .setPositiveButton("确定", (d, w) -> result.confirm())
                        .setNegativeButton("取消", (d, w) -> result.cancel())
                        .setOnCancelListener(d -> result.cancel())
                        .show();
                return true;
            }

            @Override
            public boolean onJsPrompt(WebView view, String url, String message, String defaultValue,
                                      final JsPromptResult result) {
                if (isFinishing()) {
                    result.cancel();
                    return true;
                }
                final EditText input = new EditText(MainActivity.this);
                input.setSingleLine(true);
                input.setText(defaultValue == null ? "" : defaultValue);
                new AlertDialog.Builder(MainActivity.this)
                        .setTitle(message)
                        .setView(padView(input))
                        .setPositiveButton("确定", (d, w) -> result.confirm(input.getText().toString()))
                        .setNegativeButton("取消", (d, w) -> result.cancel())
                        .setOnCancelListener(d -> result.cancel())
                        .show();
                return true;
            }
        });

        web.setDownloadListener(new DownloadListener() {
            @Override
            public void onDownloadStart(String url, String userAgent, String contentDisposition,
                                        String mimetype, long contentLength) {
                startDownload(url, userAgent, contentDisposition, mimetype);
            }
        });
    }

    // ---------------------------------------------------------------- loading

    private void load(String url) {
        if (web != null) web.setVisibility(View.VISIBLE);
        if (web != null) web.loadUrl(url);
    }

    private boolean isSameServer(Uri uri) {
        if (uri == null || origin == null) return false;
        String s = uri.toString();
        return s.equals(origin) || s.startsWith(origin + "/")
                || s.startsWith(origin + "?") || s.startsWith(origin + "#");
    }

    private void openExternal(Uri uri) {
        if (uri == null) return;
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
        if (!scheme.equals("http") && !scheme.equals("https")) return;
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, uri));
        } catch (ActivityNotFoundException e) {
            Toast.makeText(this, "没有可以打开该链接的应用", Toast.LENGTH_SHORT).show();
        }
    }

    private void showConnectError() {
        if (isFinishing() || (errorDialog != null && errorDialog.isShowing())) return;
        if (web != null) web.setVisibility(View.INVISIBLE);
        final String current = origin;
        errorDialog = new AlertDialog.Builder(this)
                .setTitle("连不上小电脑")
                .setMessage("请检查：\n1. 手机和小电脑在同一个 Wi-Fi\n2. 小电脑上「局域网快传」正在运行\n3. 当前地址：" + current
                        + "\n\n如果小电脑的 IP 变了，点「改地址」重新填写。")
                .setPositiveButton("重试", (d, w) -> load(current + "/"))
                .setNeutralButton("改地址", (d, w) -> showAddressDialog())
                .setNegativeButton("退出", (d, w) -> finish())
                .setOnCancelListener(d -> finish())
                .show();
    }

    // ------------------------------------------------------------- file picker

    private void pickFiles() {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("*/*");
        intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        try {
            startActivityForResult(intent, REQ_PICK_FILES);
            return;
        } catch (ActivityNotFoundException ignored) {
            // fall through to GET_CONTENT
        }
        Intent alt = new Intent(Intent.ACTION_GET_CONTENT);
        alt.addCategory(Intent.CATEGORY_OPENABLE);
        alt.setType("*/*");
        alt.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        alt.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        try {
            startActivityForResult(Intent.createChooser(alt, "选择文件"), REQ_PICK_FILES);
        } catch (ActivityNotFoundException e) {
            if (pendingFileCallback != null) {
                pendingFileCallback.onReceiveValue(null);
                pendingFileCallback = null;
            }
            Toast.makeText(this, "没有可用的文件选择器", Toast.LENGTH_SHORT).show();
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode != REQ_PICK_FILES) {
            super.onActivityResult(requestCode, resultCode, data);
            return;
        }
        ValueCallback<Uri[]> cb = pendingFileCallback;
        pendingFileCallback = null;
        if (cb == null) {
            super.onActivityResult(requestCode, resultCode, data);
            return;
        }
        List<Uri> picks = new ArrayList<>();
        if (resultCode == RESULT_OK && data != null) {
            ClipData clip = data.getClipData();
            if (clip != null) {
                for (int i = 0; i < clip.getItemCount(); i++) {
                    Uri u = clip.getItemAt(i).getUri();
                    if (u != null) picks.add(u);
                }
            }
            if (picks.isEmpty() && data.getData() != null) {
                picks.add(data.getData());
            }
        }
        if (picks.isEmpty()) cb.onReceiveValue(null);
        else cb.onReceiveValue(picks.toArray(new Uri[0]));
    }

    // ---------------------------------------------------------------- download

    private void startDownload(String url, String userAgent, String contentDisposition, String mimetype) {
        Uri uri;
        try {
            uri = Uri.parse(url);
        } catch (Exception e) {
            Toast.makeText(this, "下载地址无效", Toast.LENGTH_SHORT).show();
            return;
        }
        if (!isSameServer(uri)) {
            openExternal(uri);
            return;
        }
        String name = parseFilename(contentDisposition);
        if (name == null || name.isEmpty()) name = "landrop-file";
        name = sanitizeFilename(name);
        String sub = "LanDrop/" + name;
        try {
            DownloadManager.Request req = new DownloadManager.Request(uri);
            if (userAgent != null && !userAgent.isEmpty()) req.addRequestHeader("User-Agent", userAgent);
            if (mimetype != null && !mimetype.isEmpty()) req.setMimeType(mimetype);
            req.setTitle(name);
            req.setDescription("局域网快传");
            req.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
            req.setAllowedOverMetered(true);
            req.setAllowedOverRoaming(false);
            String where;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                req.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, sub);
                where = "下载/LanDrop/";
            } else {
                req.setDestinationInExternalFilesDir(this, Environment.DIRECTORY_DOWNLOADS, sub);
                where = "本应用目录（Download/LanDrop）";
            }
            DownloadManager dm = (DownloadManager) getSystemService(DOWNLOAD_SERVICE);
            if (dm == null) throw new IllegalStateException("下载服务不可用");
            dm.enqueue(req);
            Toast.makeText(this, "开始下载：" + name + "\n保存到 " + where, Toast.LENGTH_LONG).show();
        } catch (Exception e) {
            Toast.makeText(this, "下载失败：" + e.getMessage(), Toast.LENGTH_LONG).show();
        }
    }

    private static String parseFilename(String contentDisposition) {
        if (contentDisposition == null) return null;
        Matcher m = Pattern.compile("filename\\*\\s*=\\s*([^;]+)").matcher(contentDisposition);
        if (m.find()) {
            String v = m.group(1).trim();
            if (v.length() > 1 && v.startsWith("\"") && v.endsWith("\"")) {
                v = v.substring(1, v.length() - 1);
            }
            int idx = v.indexOf("''");
            if (idx >= 0) v = v.substring(idx + 2);
            try {
                return URLDecoder.decode(v, "UTF-8");
            } catch (Exception ignored) {
                // fall through to plain filename=
            }
        }
        m = Pattern.compile("filename\\s*=\\s*\"?([^\";]+)\"?").matcher(contentDisposition);
        if (m.find()) return m.group(1).trim();
        return null;
    }

    private static String sanitizeFilename(String raw) {
        String s = raw.replaceAll("[\\\\/:*?\"<>|\\x00-\\x1f]", "_").trim();
        while (s.startsWith(".")) s = s.substring(1);
        if (s.isEmpty()) s = "landrop-file";
        if (s.length() > 120) {
            String ext = "";
            int i = s.lastIndexOf('.');
            if (i > 0 && s.length() - i <= 12) ext = s.substring(i);
            s = s.substring(0, 120 - ext.length()) + ext;
        }
        return s;
    }

    // ---------------------------------------------------------------- address

    private View padView(View child) {
        FrameLayout box = new FrameLayout(this);
        int pad = Math.round(22 * getResources().getDisplayMetrics().density);
        box.setPadding(pad, pad / 2, pad, 0);
        box.addView(child, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        return box;
    }

    private void showAddressDialog() {
        if (isFinishing()) return;
        if (addressDialog != null && addressDialog.isShowing()) return;
        final EditText input = new EditText(this);
        input.setSingleLine(true);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        input.setHint(DEFAULT_ORIGIN);
        input.setText(origin);
        input.setSelection(input.getText().length());

        final AlertDialog dlg = new AlertDialog.Builder(this)
                .setTitle("小电脑地址")
                .setMessage("填写运行「局域网快传」服务的局域网地址，例如 " + DEFAULT_ORIGIN)
                .setView(padView(input))
                .setPositiveButton("保存", null)
                .setNegativeButton("取消", null)
                .create();
        dlg.setOnShowListener(d -> {
            dlg.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v -> {
                String o = normalizeOrigin(input.getText().toString());
                if (o == null) {
                    Toast.makeText(MainActivity.this, "地址格式不对，例如 " + DEFAULT_ORIGIN, Toast.LENGTH_SHORT).show();
                    return;
                }
                prefs.edit().putString(KEY_ORIGIN, o).apply();
                origin = o;
                dlg.dismiss();
                load(origin + "/");
            });
            dlg.getButton(AlertDialog.BUTTON_NEGATIVE).setOnClickListener(v -> dlg.dismiss());
        });
        addressDialog = dlg;
        dlg.show();
    }

    private static String normalizeOrigin(String input) {
        if (input == null) return null;
        String s = input.trim();
        if (s.isEmpty()) return null;
        if (!s.startsWith("http://") && !s.startsWith("https://")) s = "http://" + s;
        Uri u;
        try {
            u = Uri.parse(s);
        } catch (Exception e) {
            return null;
        }
        String scheme = u.getScheme() == null ? "" : u.getScheme().toLowerCase(Locale.ROOT);
        String host = u.getHost();
        if (host == null || host.isEmpty()) return null;
        if (!scheme.equals("http") && !scheme.equals("https")) return null;
        if (!host.matches("[A-Za-z0-9.\\-]+")) return null;
        int port = u.getPort();
        if (port <= 0) port = DEFAULT_PORT;
        if (port > 65535) return null;
        return scheme + "://" + host + ":" + port;
    }

    // ---------------------------------------------------------------- lifecycle

    @Override
    protected void onPause() {
        if (web != null) CookieManager.getInstance().flush();
        super.onPause();
    }

    @Override
    public void onBackPressed() {
        if (addressDialog != null && addressDialog.isShowing()) {
            addressDialog.dismiss();
            return;
        }
        if (web != null && web.canGoBack()) {
            web.goBack();
            return;
        }
        long now = System.currentTimeMillis();
        if (now - lastBackAt < 1600L) {
            super.onBackPressed();
            return;
        }
        lastBackAt = now;
        Toast.makeText(this, "再按一次退出", Toast.LENGTH_SHORT).show();
    }

    @Override
    protected void onDestroy() {
        if (addressDialog != null && addressDialog.isShowing()) addressDialog.dismiss();
        if (errorDialog != null && errorDialog.isShowing()) errorDialog.dismiss();
        if (web != null) {
            web.stopLoading();
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }
}
