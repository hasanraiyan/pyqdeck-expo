import React, { useMemo, useState } from 'react';
import { Platform, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { WebView } from 'react-native-webview';
import { Feather } from '@expo/vector-icons';
import { COLORS, FONTS } from '../theme/colors';
import { TopicNotesPdf } from '../types/syllabus';
import { CircleLoader } from './CircleLoader';

const PDFJS_VERSION = '3.11.174';

const buildPdfHtml = (pdfUrl: string) => {
  const safeUrl = JSON.stringify(pdfUrl);
  return `<!DOCTYPE html>
<html>
<head>
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=5.0, user-scalable=yes" />
  <style>
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      background: #f5f5f7;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      -webkit-user-select: none;
      user-select: none;
      -webkit-touch-callout: none;
    }
    #status {
      position: sticky;
      top: 0;
      z-index: 10;
      background: rgba(255, 255, 255, 0.94);
      backdrop-filter: blur(6px);
      border-bottom: 1px solid #e5e7eb;
      padding: 8px 12px;
      font-size: 12px;
      color: #4b5563;
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    #pages {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 10px;
      padding: 10px 8px 24px;
    }
    canvas {
      display: block;
      width: 100%;
      max-width: 900px;
      height: auto;
      background: #ffffff;
      border-radius: 6px;
      box-shadow: 0 1px 4px rgba(0, 0, 0, 0.08);
    }
    #error {
      display: none;
      padding: 32px 16px;
      text-align: center;
      color: #b91c1c;
      font-size: 14px;
    }
  </style>
  <script src="https://cdnjs.cloudflare.com/ajax/libs/pdf.js/${PDFJS_VERSION}/pdf.min.js"></script>
</head>
<body oncontextmenu="return false;">
  <div id="status">
    <span id="pageInfo">Loading PDF...</span>
    <span>Pinch to zoom</span>
  </div>
  <div id="error">Could not render this PDF. Please check your connection and retry.</div>
  <div id="pages"></div>
  <script>
    (function () {
      var url = ${safeUrl};
      var pagesEl = document.getElementById('pages');
      var pageInfoEl = document.getElementById('pageInfo');
      var errorEl = document.getElementById('error');

      function post(msg) {
        if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
          window.ReactNativeWebView.postMessage(JSON.stringify(msg));
        }
      }

      if (!window.pdfjsLib) {
        errorEl.style.display = 'block';
        pageInfoEl.textContent = 'Viewer unavailable';
        post({ type: 'error' });
        return;
      }

      window.pdfjsLib.GlobalWorkerOptions.workerSrc =
        'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/${PDFJS_VERSION}/pdf.worker.min.js';

      window.pdfjsLib.getDocument({ url: url, withCredentials: false }).promise
        .then(function (pdf) {
          var total = pdf.numPages;
          pageInfoEl.textContent = total + (total === 1 ? ' page' : ' pages');
          post({ type: 'loaded', totalPages: total });

          var dpr = Math.min(window.devicePixelRatio || 1.5, 2.5);
          var containerWidth = Math.max(window.innerWidth - 16, 300);

          var chain = Promise.resolve();
          for (var p = 1; p <= total; p++) {
            (function (pageNum) {
              chain = chain.then(function () {
                return pdf.getPage(pageNum).then(function (page) {
                  var unscaled = page.getViewport({ scale: 1 });
                  var scale = (containerWidth / unscaled.width) * dpr;
                  var viewport = page.getViewport({ scale: scale });
                  var canvas = document.createElement('canvas');
                  canvas.width = viewport.width;
                  canvas.height = viewport.height;
                  pagesEl.appendChild(canvas);
                  var ctx = canvas.getContext('2d');
                  return page.render({ canvasContext: ctx, viewport: viewport }).promise;
                });
              });
            })(p);
          }
          return chain;
        })
        .catch(function (err) {
          errorEl.style.display = 'block';
          pageInfoEl.textContent = 'Failed to load PDF';
          post({ type: 'error', message: err && err.message ? err.message : 'Load failed' });
        });
    })();
  </script>
</body>
</html>`;
};

const formatBytes = (bytes?: number) => {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

export const TopicPdfViewer = ({ pdf }: { pdf: TopicNotesPdf }) => {
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  const html = useMemo(() => buildPdfHtml(pdf.url), [pdf.url]);

  const retry = () => {
    setFailed(false);
    setLoading(true);
    setReloadKey((k) => k + 1);
  };

  if (Platform.OS === 'web') {
    return (
      <View style={styles.container}>
        <View style={styles.metaBar}>
          <Feather name="file-text" size={14} color={COLORS.primary} />
          <Text style={styles.metaText} numberOfLines={1}>
            {pdf.fileName || 'Topic Notes.pdf'}
            {pdf.sizeBytes ? ` • ${formatBytes(pdf.sizeBytes)}` : ''}
          </Text>
        </View>
        <iframe
          key={reloadKey}
          src={pdf.url}
          title={pdf.fileName || 'Topic Notes PDF'}
          style={{ flex: 1, width: '100%', height: '100%', border: 'none', minHeight: 520 } as any}
        />
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <View style={styles.metaBar}>
        <Feather name="file-text" size={14} color={COLORS.primary} />
        <Text style={styles.metaText} numberOfLines={1}>
          {pdf.fileName || 'Topic Notes.pdf'}
          {pdf.sizeBytes ? ` • ${formatBytes(pdf.sizeBytes)}` : ''}
        </Text>
      </View>

      {failed ? (
        <View style={styles.center}>
          <Feather name="alert-circle" size={24} color={COLORS.error} />
          <Text style={styles.errorText}>Could not load the PDF inside the viewer.</Text>
          <TouchableOpacity style={styles.retryBtn} onPress={retry} activeOpacity={0.75}>
            <Text style={styles.retryText}>Retry</Text>
          </TouchableOpacity>
        </View>
      ) : (
        <View style={styles.webWrap}>
          <WebView
            key={`${pdf.url}:${reloadKey}`}
            source={{ html }}
            originWhitelist={['*']}
            javaScriptEnabled
            domStorageEnabled
            allowFileAccess={false}
            setSupportMultipleWindows={false}
            onMessage={(e) => {
              try {
                const msg = JSON.parse(e.nativeEvent.data);
                if (msg.type === 'loaded') setLoading(false);
                if (msg.type === 'error') {
                  setLoading(false);
                  setFailed(true);
                }
              } catch {}
            }}
            onError={() => {
              setLoading(false);
              setFailed(true);
            }}
            style={styles.webView}
          />
          {loading && (
            <View style={styles.loaderOverlay} pointerEvents="none">
              <CircleLoader color={COLORS.primary} dotSize={6} size={40} />
              <Text style={styles.loadingText}>Rendering PDF...</Text>
            </View>
          )}
        </View>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.background },
  metaBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 8,
    backgroundColor: COLORS.surface,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: COLORS.border,
  },
  metaText: {
    flex: 1,
    fontSize: 12.5,
    fontFamily: FONTS.medium,
    color: COLORS.text,
  },
  webWrap: { flex: 1, position: 'relative' },
  webView: { flex: 1, backgroundColor: '#f5f5f7' },
  loaderOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.88)',
    gap: 10,
  },
  loadingText: { fontSize: 12.5, color: COLORS.textSubtle },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
    gap: 10,
  },
  errorText: { fontSize: 13.5, color: COLORS.textMuted, textAlign: 'center' },
  retryBtn: {
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 8,
    backgroundColor: COLORS.primary,
  },
  retryText: { color: '#fff', fontSize: 13, fontFamily: FONTS.semiBold },
});
