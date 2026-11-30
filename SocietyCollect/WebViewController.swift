import UIKit
import WebKit

/// iOS shell for the SocietyCollect web app (same www files as the Android APK).
/// - Serves the bundled www folder from app://localhost so storage (IndexedDB/localStorage) persists.
/// - Office-server calls (http://192.168.x.x:8000/...) go through native networking, so iOS web
///   security rules (mixed content / CORS) can't block them.
/// - window.AndroidBridge is provided too, so WhatsApp / SMS / Share work exactly like on Android.
final class WebViewController: UIViewController, WKNavigationDelegate, WKUIDelegate,
                                WKScriptMessageHandler, WKScriptMessageHandlerWithReply {

    private static let scheme = "app"
    private var webView: WKWebView!
    private let brand = UIColor(red: 0x13 / 255.0, green: 0x29 / 255.0, blue: 0x4B / 255.0, alpha: 1)

    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = brand

        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        if let root = Bundle.main.url(forResource: "www", withExtension: nil) {
            config.setURLSchemeHandler(LocalFileSchemeHandler(root: root), forURLScheme: Self.scheme)
        }
        let ucc = config.userContentController
        ucc.add(self, name: "bridge")
        ucc.addScriptMessageHandler(self, contentWorld: .page, name: "nativeFetch")
        ucc.addUserScript(WKUserScript(source: Self.shim, injectionTime: .atDocumentStart, forMainFrameOnly: true))

        webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.isOpaque = false
        webView.backgroundColor = brand
        webView.scrollView.backgroundColor = brand
        webView.allowsBackForwardNavigationGestures = true
        webView.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(webView)
        let g = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            webView.topAnchor.constraint(equalTo: g.topAnchor),
            webView.bottomAnchor.constraint(equalTo: g.bottomAnchor),
            webView.leadingAnchor.constraint(equalTo: g.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: g.trailingAnchor),
        ])
        webView.load(URLRequest(url: URL(string: "\(Self.scheme)://localhost/index.html")!))
    }

    // MARK: JavaScript injected before the app's own scripts
    private static let shim = """
    (function () {
      var h = window.webkit && window.webkit.messageHandlers;
      if (!h) return;
      window.AndroidBridge = {
        openWhatsApp: function (phone, text) { h.bridge.postMessage({ a: 'whatsapp', phone: String(phone || ''), text: String(text || '') }); },
        openSms: function (phone, text) { h.bridge.postMessage({ a: 'sms', phone: String(phone || ''), text: String(text || '') }); },
        shareText: function (text) { h.bridge.postMessage({ a: 'share', text: String(text || '') }); }
      };
      var orig = window.fetch ? window.fetch.bind(window) : null;
      window.fetch = function (input, init) {
        init = init || {};
        var req = (typeof input === 'object' && input) ? input : null;
        var url = typeof input === 'string' ? input : (req && req.url) ? req.url : String(input);
        var abs;
        try { abs = new URL(url, location.href); } catch (e) { return orig(input, init); }
        if (abs.protocol !== 'http:' && abs.protocol !== 'https:') return orig(input, init);
        var body = init.body;
        if (body != null && typeof body !== 'string') {
          if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) body = body.toString();
          else return orig(input, init);
        }
        var headers = {}, src = init.headers || (req && req.headers);
        if (src) {
          if (typeof Headers !== 'undefined' && src instanceof Headers) src.forEach(function (v, k) { headers[k] = v; });
          else if (Array.isArray(src)) src.forEach(function (p) { headers[p[0]] = p[1]; });
          else for (var k in src) headers[k] = String(src[k]);
        }
        var method = String(init.method || (req && req.method) || 'GET').toUpperCase();
        return h.nativeFetch.postMessage({ url: abs.href, method: method, headers: headers, body: body == null ? '' : body })
          .then(function (r) {
            if (!r || r.error) throw new TypeError((r && r.error) || 'Network request failed');
            var nobody = r.status === 204 || r.status === 205 || r.status === 304 || method === 'HEAD';
            return new Response(nobody ? null : r.body, { status: r.status, statusText: r.statusText || '', headers: r.headers || {} });
          });
      };
    })();
    """

    // MARK: Native networking for the office server (replaces fetch for http/https URLs)
    func userContentController(_ ucc: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard let d = message.body as? [String: Any], let s = d["url"] as? String, let url = URL(string: s) else {
            replyHandler(["error": "Bad request"], nil); return
        }
        var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 30)
        req.httpMethod = (d["method"] as? String) ?? "GET"
        for (k, v) in (d["headers"] as? [String: Any]) ?? [:] { req.setValue("\(v)", forHTTPHeaderField: k) }
        if let b = d["body"] as? String, !b.isEmpty, req.httpMethod != "GET" { req.httpBody = Data(b.utf8) }
        URLSession.shared.dataTask(with: req) { data, resp, err in
            DispatchQueue.main.async {
                if let err = err { replyHandler(["error": err.localizedDescription], nil); return }
                guard let http = resp as? HTTPURLResponse else { replyHandler(["error": "No response"], nil); return }
                var headers: [String: String] = [:]
                for (k, v) in http.allHeaderFields { headers["\(k)".lowercased()] = "\(v)" }
                headers.removeValue(forKey: "content-encoding")   // body is already decoded
                headers.removeValue(forKey: "content-length")
                replyHandler(["status": http.statusCode,
                              "statusText": HTTPURLResponse.localizedString(forStatusCode: http.statusCode),
                              "headers": headers,
                              "body": String(decoding: data ?? Data(), as: UTF8.self)], nil)
            }
        }.resume()
    }

    // MARK: WhatsApp / SMS / Share (same calls the Android app makes)
    func userContentController(_ ucc: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let d = message.body as? [String: String] else { return }
        let text = d["text"] ?? ""
        switch d["a"] {
        case "whatsapp":
            let phone = (d["phone"] ?? "").filter { $0.isNumber }
            let app = URL(string: "whatsapp://send?phone=\(phone)&text=\(enc(text))")
            if let app = app, UIApplication.shared.canOpenURL(app) {
                UIApplication.shared.open(app)
            } else if let web = URL(string: "https://api.whatsapp.com/send?phone=\(phone)&text=\(enc(text))") {
                UIApplication.shared.open(web)
            }
        case "sms":
            let phone = (d["phone"] ?? "").filter { $0.isNumber || $0 == "+" }
            if let u = URL(string: "sms:\(phone)&body=\(enc(text))") {
                UIApplication.shared.open(u) { ok in if !ok { self.toast("Could not open Messages.") } }
            }
        case "share":
            let vc = UIActivityViewController(activityItems: [text], applicationActivities: nil)
            if let pop = vc.popoverPresentationController {   // required on iPad
                pop.sourceView = view
                pop.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.maxY - 80, width: 1, height: 1)
                pop.permittedArrowDirections = []
            }
            topController().present(vc, animated: true)
        default:
            break
        }
    }

    private func enc(_ s: String) -> String {
        let allowed = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")
        return s.addingPercentEncoding(withAllowedCharacters: allowed) ?? ""
    }

    // MARK: Links that leave the app (gateway links, maps, etc.)
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url, let s = url.scheme?.lowercased() else { decisionHandler(.allow); return }
        if s == Self.scheme || s == "about" || s == "blob" || s == "data" { decisionHandler(.allow); return }
        UIApplication.shared.open(url) { ok in if !ok { self.toast("No app found to open: \(s)") } }
        decisionHandler(.cancel)
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url { UIApplication.shared.open(url) }
        return nil
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { webView.reload() }

    // MARK: alert() / confirm() / prompt() — WKWebView shows nothing unless the app does this
    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let a = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        a.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler() })
        showDialog(a) { completionHandler() }
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let a = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        a.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(false) })
        a.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(true) })
        showDialog(a) { completionHandler(false) }
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
        let a = UIAlertController(title: nil, message: prompt, preferredStyle: .alert)
        a.addTextField { $0.text = defaultText }
        a.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(nil) })
        a.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(a.textFields?.first?.text) })
        showDialog(a) { completionHandler(nil) }
    }

    /// Presents a dialog; if that's impossible (another one is already up), answers at once so the page never hangs.
    private func showDialog(_ a: UIAlertController, fallback: @escaping () -> Void) {
        let top = topController()
        if top is UIAlertController || view.window == nil { fallback(); return }
        top.present(a, animated: true)
    }

    private func topController() -> UIViewController {
        var top: UIViewController = self
        while let p = top.presentedViewController { top = p }
        return top
    }

    private func toast(_ msg: String) {
        DispatchQueue.main.async {
            let a = UIAlertController(title: nil, message: msg, preferredStyle: .alert)
            a.addAction(UIAlertAction(title: "OK", style: .default))
            if !(self.topController() is UIAlertController) { self.topController().present(a, animated: true) }
        }
    }
}

/// Serves files from the app bundle's www folder at app://localhost/...
final class LocalFileSchemeHandler: NSObject, WKURLSchemeHandler {
    private let root: URL
    init(root: URL) { self.root = root.standardizedFileURL }

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url else { return }
        var path = url.path
        if path.isEmpty || path == "/" || path.hasSuffix("/") { path += path.hasSuffix("/") ? "index.html" : "/index.html" }
        let file = root.appendingPathComponent(String(path.drop(while: { $0 == "/" }))).standardizedFileURL
        guard file.path.hasPrefix(root.path), let data = try? Data(contentsOf: file) else {
            let r = HTTPURLResponse(url: url, statusCode: 404, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "text/plain"])!
            task.didReceive(r); task.didReceive(Data("Not found".utf8)); task.didFinish()
            return
        }
        let headers = ["Content-Type": Self.mime(file.pathExtension.lowercased()),
                       "Content-Length": "\(data.count)",
                       "Cache-Control": "no-cache"]
        task.didReceive(HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: headers)!)
        task.didReceive(data)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}

    private static func mime(_ ext: String) -> String {
        switch ext {
        case "html", "htm": return "text/html; charset=utf-8"
        case "js": return "text/javascript; charset=utf-8"
        case "css": return "text/css; charset=utf-8"
        case "json": return "application/json; charset=utf-8"
        case "png": return "image/png"
        case "jpg", "jpeg": return "image/jpeg"
        case "svg": return "image/svg+xml"
        case "ttf": return "font/ttf"
        case "woff": return "font/woff"
        case "woff2": return "font/woff2"
        default: return "application/octet-stream"
        }
    }
}
