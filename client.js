window.__ModuleLoader__.load({
  id: 'dsh-model-router-gateway',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useCallback } = React;

    const NS = 'dsh-model-router-gateway';
    const PKG = 'dsh-model-router-gateway';
    const ROW_ID = 'dsh-model-router-gateway';
    const ROW_CONFIG_KEY = PKG + '#' + ROW_ID;
    const BASE = '/api/model-router-gateway';

    // ---------------------------------------------------------------- styles

    const styles = {
      page: { padding: '4px 2px', fontFamily: 'inherit', color: 'inherit' },
      row: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' },
      card: {
        border: '1px solid var(--dsw-alias-border, #e5e7eb)',
        borderRadius: 8,
        padding: 12,
        marginBottom: 10,
        background: 'var(--dsw-alias-surface, transparent)',
      },
      input: {
        width: '100%',
        boxSizing: 'border-box',
        padding: '6px 8px',
        borderRadius: 6,
        border: '1px solid var(--dsw-alias-border, #d1d5db)',
        background: 'var(--dsw-alias-input, transparent)',
        color: 'inherit',
        fontSize: 13,
      },
      btn: {
        border: '1px solid var(--dsw-alias-border, #d1d5db)',
        borderRadius: 6,
        padding: '5px 10px',
        background: 'transparent',
        color: 'inherit',
        cursor: 'pointer',
        fontSize: 13,
      },
      btnPrimary: {
        border: 'none',
        borderRadius: 6,
        padding: '6px 12px',
        background: '#4f46e5',
        color: '#fff',
        cursor: 'pointer',
        fontSize: 13,
      },
      btnDanger: {
        border: 'none',
        borderRadius: 6,
        padding: '5px 10px',
        background: '#ef4444',
        color: '#fff',
        cursor: 'pointer',
        fontSize: 12,
      },
      muted: { opacity: 0.65, fontSize: 12 },
      chip: {
        display: 'inline-block',
        borderRadius: 10,
        padding: '1px 8px',
        fontSize: 12,
        marginRight: 6,
        marginBottom: 4,
        background: 'rgba(79,70,229,0.12)',
        color: '#4f46e5',
      },
      label: { fontSize: 12, opacity: 0.75, marginBottom: 4 },
      providerHeader: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 8,
        padding: '6px 0',
        borderBottom: '1px solid var(--dsw-alias-border, #eee)',
        cursor: 'pointer',
      },
      modelGrid: {
        display: 'flex',
        flexWrap: 'wrap',
        gap: '4px 12px',
        padding: '8px 0',
        maxHeight: 220,
        overflowY: 'auto',
      },
      check: { display: 'flex', alignItems: 'center', gap: 4, fontSize: 12, minWidth: 160 },
      chipBig: {
        display: 'inline-flex',
        alignItems: 'center',
        gap: 2,
        borderRadius: 12,
        padding: '4px 10px',
        fontSize: 14,
        marginRight: 8,
        marginBottom: 6,
        background: 'rgba(79,70,229,0.12)',
        color: '#4f46e5',
      },
      orderBtn: {
        border: '1px solid var(--dsw-alias-border, #d1d5db)',
        borderRadius: 6,
        padding: '3px 9px',
        background: 'transparent',
        color: 'inherit',
        cursor: 'pointer',
        fontSize: 14,
        lineHeight: '16px',
      },
      dragHandle: {
        cursor: 'grab',
        opacity: 0.55,
        fontSize: 15,
        padding: '0 4px',
        userSelect: 'none',
      },
      editingCard: {
        border: '2px solid #4f46e5',
        borderRadius: 8,
        padding: 12,
        marginBottom: 10,
        background: 'rgba(79,70,229,0.06)',
      },
      docsPre: {
        whiteSpace: 'pre-wrap',
        wordBreak: 'break-word',
        fontSize: 13,
        lineHeight: 1.55,
        margin: 0,
        fontFamily: 'inherit',
        maxHeight: 420,
        overflowY: 'auto',
      },
    };

    // ---------------------------------------------------- display-name maps

    /** provider id -> display name, from /config providers. */
    function buildProviderNames(providers) {
      const map = {};
      for (const p of providers || []) {
        if (p && p.id && p.name) map[p.id] = p.name;
      }
      return map;
    }

    /** provider id -> { model id -> display name }. */
    function buildModelNames(providers) {
      const map = {};
      for (const p of providers || []) {
        if (!p || !p.id || !Array.isArray(p.models)) continue;
        const inner = {};
        for (const m of p.models) {
          if (m && m.id && m.name && m.name !== m.id) inner[m.id] = m.name;
        }
        map[p.id] = inner;
      }
      return map;
    }

    /** "provider/model" -> human label, falling back to the raw ids. */
    function modelLabel(providerNames, modelNames, provider, model) {
      const pid = providerNames[provider] || provider;
      const mid = (modelNames[provider] && modelNames[provider][model]) || model;
      return `${pid} · ${mid}`;
    }

    // ------------------------------------------------ minimal markdown text

    /**
     * Very small markdown subset, returned as plain strings composed with the
     * `h()` callsite: headings/bold/inline code are flattened, fenced blocks
     * keep their text with a marker, tables degrade to row-per-line text.
     * No HTML is ever produced from the markdown itself (data, not code).
     */
    function markdownToText(md) {
      const out = [];
      let inFence = false;
      for (const raw of String(md || '').split(/\r?\n/)) {
        const line = raw;
        if (/^```/.test(line.trim())) {
          inFence = !inFence;
          out.push(inFence ? '┌ ' : '└─');
          continue;
        }
        if (inFence) {
          out.push('   ' + line);
          continue;
        }
        let t = line;
        t = t.replace(/^#{1,6}\s*/, '');
        t = t.replace(/^\s*[*+-]\s/, '• ');
        t = t.replace(/\*\*([^*]+)\*\*/g, '$1');
        t = t.replace(/`([^`]+)`/g, '$1');
        t = t.replace(/^>\s?/, '');
        const link = t.match(/\[([^\]]+)\]\((https?:[^)]+)\)/);
        if (link) t = t.replace(link[0], `${link[1]} (${link[2]})`);
        if (/^\s*\|?\s*:?-{2,}/.test(t)) continue;
        out.push(t);
      }
      return out.join('\n');
    }

    // ---------------------------------------------------------------- helpers

    async function fetchJson(url, options) {
      const res = await fetch(url, options);
      const text = await res.text();
      let data = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = null;
      }
      if (!res.ok) {
        throw new Error(
          (data && data.error && data.error.message) || data?.error || text || `HTTP ${res.status}`,
        );
      }
      return data;
    }

    // ------------------------------------------------------------------- view

    function ModelRouterGatewayCard(props) {
      const view = props && props.view;
      const showNavToggle = !(props && props.showNavToggle === false);
      const React_ = React;
      const useRef = React_.useRef;
      const useMemo = React_.useMemo;
      const [loading, setLoading] = useState(true);
      const [error, setError] = useState('');
      const [config, setConfig] = useState(null);
      const [routes, setRoutes] = useState([]);
      const [providers, setProviders] = useState([]);
      const [keyDraft, setKeyDraft] = useState('');
      const [visibility, setVisibility] = useState({});
      const [expanded, setExpanded] = useState({});
      const [editing, setEditing] = useState(null);
      const [draftId, setDraftId] = useState('');
      const [draftName, setDraftName] = useState('');
      const [draftStrategy, setDraftStrategy] = useState('fallback');
      const [draftModels, setDraftModels] = useState([{ provider: '', model: '' }]);
      const [settingsDraft, setSettingsDraft] = useState({
        defaultTimeoutMs: 60000,
        maxRetryPerModel: 1,
        failureCooldownMs: 60000,
      });
      const [debugLog, setDebugLog] = useState(false);
      const [debugLogPath, setDebugLogPath] = useState('');
      const [debugOpen, setDebugOpen] = useState(false);
      const [debugEntries, setDebugEntries] = useState([]);
      const [debugLoading, setDebugLoading] = useState(false);
      const [debugMsg, setDebugMsg] = useState('');
      const [open, setOpen] = useState(view === 'page');
      const [saving, setSaving] = useState(false);
      const [update, setUpdate] = useState(null);
      const [cooldowns, setCooldowns] = useState([]);
      const [checking, setChecking] = useState(false);
      const [copied, setCopied] = useState('');
      const [dragOver, setDragOver] = useState(-1);
      const [docsOpen, setDocsOpen] = useState(false);
      const [docsText, setDocsText] = useState('');
      const [docsLoading, setDocsLoading] = useState(false);
      const [formOpen, setFormOpen] = useState(false);
      // 1.0.5: gateway block collapse, visibility filter box, and per-block
      // inline status messages (top-level error kept for load failures).
      const [gatewayOpen, setGatewayOpen] = useState(true);
      const [modelFilter, setModelFilter] = useState('');
      const [formError, setFormError] = useState('');
      const [gatewayMsg, setGatewayMsg] = useState('');
      const [visMsg, setVisMsg] = useState('');
      const [navEnabled, setNavEnabled] = useState(false);
      const [navMsg, setNavMsg] = useState('');
      const [keysDraft, setKeysDraft] = useState([]);
      const [keyName, setKeyName] = useState('');
      const [keyRoute, setKeyRoute] = useState('');
      const [keyValue, setKeyValue] = useState('');
      const [keysMsg, setKeysMsg] = useState('');
      const editFormRef = useRef(null);
      const moveTimer = useRef(null);

      const providerNames = useMemo(() => buildProviderNames(providers), [providers]);
      const modelNames = useMemo(() => buildModelNames(providers), [providers]);

      const load = useCallback(async () => {
        setLoading(true);
        setError('');
        try {
          const data = await fetchJson(BASE + '/config');
          setConfig(data);
          setRoutes(Array.isArray(data.routes) ? data.routes : []);
          setProviders(Array.isArray(data.providers) ? data.providers : []);
          setKeyDraft(data.masked ? '' : data.gatewayKey || '');
          if (data.update) setUpdate(data.update);
          setCooldowns(Array.isArray(data.cooldowns) ? data.cooldowns : []);
          const st = data.settings || {};
          setSettingsDraft({
            defaultTimeoutMs: typeof st.defaultTimeoutMs === 'number' ? st.defaultTimeoutMs : 60000,
            maxRetryPerModel: typeof st.maxRetryPerModel === 'number' ? st.maxRetryPerModel : 1,
            failureCooldownMs: typeof st.failureCooldownMs === 'number' ? st.failureCooldownMs : 60000,
          });
          setDebugLog(data.debugLog === true);
          setDebugLogPath(typeof data.debugLogPath === 'string' ? data.debugLogPath : '');
          const vis = {};
          const raw = data.modelVisibility || {};
          for (const [pid, list] of Object.entries(raw)) {
            if (Array.isArray(list)) vis[pid] = list.map(String);
          }
          setVisibility(vis);
          setNavEnabled(data.navEnabled === true);
          setKeysDraft(
            Array.isArray(data.gatewayKeys)
              ? data.gatewayKeys.map((k) => ({
                  name: String(k.name ?? ''),
                  key: String(k.key ?? ''),
                  route: String(k.route ?? ''),
                }))
              : [],
          );
        } catch (e) {
          setError(e && e.message ? e.message : String(e));
        } finally {
          setLoading(false);
        }
      }, []);

      useEffect(() => {
        load();
      }, [load]);

      const masked = !!(config && config.masked);
      const savedKey = masked ? '' : config && config.gatewayKey ? config.gatewayKey : '';

      const toggleNav = useCallback(async () => {
        if (!savedKey) return;
        const next = !navEnabled;
        setNavMsg('保存中…');
        try {
          await fetchJson(BASE + '/admin/settings', {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              authorization: `Bearer ${savedKey}`,
            },
            body: JSON.stringify({ navEnabled: next }),
          });
          setNavEnabled(next);
          if (props && props.nav && typeof props.nav.set === 'function') props.nav.set(next);
          setNavMsg(next ? '已显示在侧边导航' : '已从侧边导航移除');
          setTimeout(() => setNavMsg(''), 2500);
        } catch (e) {
          setNavMsg(`失败：${e && e.message ? e.message : String(e)}`);
        }
      }, [navEnabled, savedKey]);

      function genGatewayKey() {
        try {
          if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
            return 'sk-' + globalThis.crypto.randomUUID().replace(/-/g, '');
          }
        } catch {
          /* fall through */
        }
        return 'sk-' + Math.random().toString(36).slice(2) + Date.now().toString(36);
      }

      function addKeyRow() {
        const value = keyValue.trim() || genGatewayKey();
        setKeysDraft([...keysDraft, { name: keyName.trim() || 'key', key: value, route: keyRoute }]);
        setKeyName('');
        setKeyValue('');
      }

      async function saveKeys() {
        if (!savedKey) return;
        setKeysMsg('保存中…');
        try {
          await fetchJson(BASE + '/admin/settings', {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              authorization: `Bearer ${savedKey}`,
            },
            body: JSON.stringify({ gatewayKeys: keysDraft }),
          });
          setKeysMsg('已保存');
          setTimeout(() => setKeysMsg(''), 2500);
        } catch (e) {
          setKeysMsg(`失败：${e && e.message ? e.message : String(e)}`);
        }
      }
      const origin =
        typeof globalThis !== 'undefined' && globalThis.location
          ? globalThis.location.origin
          : '';
      const publicPort = config && typeof config.publicPort === 'number' ? config.publicPort : 0;
      const lanIps = (config && config.lanIps) || [];
      const lanIp = lanIps[0] || '';
      let phoneBase;
      if (publicPort > 0) {
        phoneBase = lanIp
          ? `http://${lanIp}:${publicPort}/v1`
          : `http://<host-ip>:${publicPort}/v1`;
      } else {
        phoneBase = origin + BASE + '/v1';
      }

      // ---------------- route CRUD ----------------

      function resetDraft() {
        setEditing(null);
        setDraftId('');
        setDraftName('');
        setDraftStrategy('fallback');
        setDraftModels([{ provider: '', model: '' }]);
        setFormError('');
      }

      // 1.0.5: create and edit never hide each other. Both entries are always
      // available; switching mode keeps the form open so the user can see what
      // changed instead of wondering why "nothing happened".
      function startCreate() {
        setEditing(null);
        setDraftId('');
        setDraftName('');
        setDraftStrategy('fallback');
        setDraftModels([{ provider: '', model: '' }]);
        setFormError('');
        setFormOpen(true);
      }

      function startEdit(route) {
        setEditing(route);
        setFormOpen(true);
        setDraftId(route.id || '');
        setDraftName(route.name || '');
        setDraftStrategy(route.strategy === 'round-robin' ? 'round-robin' : 'fallback');
        const models = Array.isArray(route.models) && route.models.length
          ? route.models.map((m) => ({ provider: m.provider || '', model: m.model || '' }))
          : [{ provider: '', model: '' }];
        setDraftModels(models);
        setOpen(true);
        // The edit form lives at the bottom of a long card; bring it into
        // view, otherwise the click looks like it did nothing.
        setTimeout(() => {
          try {
            if (editFormRef.current && editFormRef.current.scrollIntoView) {
              editFormRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }
          } catch {
            /* scroll is a convenience only */
          }
        }, 60);
      }

      // 1.0.5: every save failure surfaces INSIDE the form (formError), not in
      // the page-top error line that scrolling hides. Field messages name the
      // offending field so a silent no-op becomes an actionable hint.
      async function saveRoute() {
        setError('');
        setFormError('');
        const models = draftModels
          .map((m) => ({
            provider: String(m.provider || '').trim(),
            model: String(m.model || '').trim(),
          }))
          .filter((m) => m.provider && m.model);
        if (!models.length) {
          setFormError('请填写至少一个完整的模型（提供商 + 模型）/ add at least one complete model');
          return;
        }
        if (editing) {
          const name = draftName.trim();
          if (!name) {
            setFormError('名称不能为空 / name is required');
            return;
          }
          try {
            await fetchJson(BASE + '/admin/routes/' + encodeURIComponent(editing.id), {
              method: 'PUT',
              headers: {
                'content-type': 'application/json',
                authorization: `Bearer ${savedKey}`,
              },
              body: JSON.stringify({ name, models, strategy: draftStrategy }),
            });
            resetDraft();
            await load();
          } catch (e) {
            setFormError(e && e.message ? e.message : String(e));
          }
          return;
        }
        const name = draftName.trim();
        const id = draftId.trim();
        if (!name) {
          setFormError('请填写名称 / name is required');
          return;
        }
        if (!id) {
          setFormError('请填写路由 ID（手机端 model 字段要用它，不能自动生成）/ route id is required');
          return;
        }
        try {
          await fetchJson(BASE + '/admin/routes', {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              authorization: `Bearer ${savedKey}`,
            },
            body: JSON.stringify({ id, name, models, strategy: draftStrategy }),
          });
          resetDraft();
          await load();
        } catch (e) {
          setFormError(e && e.message ? e.message : String(e));
        }
      }

      async function removeRoute(route) {
        if (typeof globalThis !== 'undefined' && typeof globalThis.confirm === 'function') {
          if (!globalThis.confirm(`删除路由组「${route.name || route.id}」？`)) return;
        }
        try {
          await fetchJson(BASE + '/admin/routes/' + encodeURIComponent(route.id), {
            method: 'DELETE',
            headers: { authorization: `Bearer ${savedKey}` },
          });
          await load();
        } catch (e) {
          setError(e && e.message ? e.message : String(e));
        }
      }

      async function toggleRoute(route) {
        try {
          await fetchJson(BASE + '/admin/routes/' + encodeURIComponent(route.id), {
            method: 'PUT',
            headers: {
              'content-type': 'application/json',
              authorization: `Bearer ${savedKey}`,
            },
            body: JSON.stringify({ enabled: route.enabled === false }),
          });
          await load();
        } catch (e) {
          setError(e && e.message ? e.message : String(e));
        }
      }

      // ---------------- chain ordering ----------------

      /**
       * Reorder a saved chain: swap locally first (instant visual feedback),
       * then PUT the final order debounced. Rapid clicks coalesce into one
       * request; failure falls back to a full reload so the UI never lies.
       */
      function moveRouteModel(route, index, dir) {
        const models = (route.models || []).slice();
        const j = index + dir;
        if (j < 0 || j >= models.length) return;
        const t = models[index];
        models[index] = models[j];
        models[j] = t;
        const moved = { ...route, models };
        setRoutes((prev) => prev.map((r) => (r.id === route.id ? moved : r)));
        if (editing && editing.id === route.id) setDraftModels(models.map((m) => ({ ...m })));
        if (moveTimer.current) clearTimeout(moveTimer.current);
        moveTimer.current = setTimeout(async () => {
          moveTimer.current = null;
          try {
            await fetchJson(BASE + '/admin/routes/' + encodeURIComponent(route.id), {
              method: 'PUT',
              headers: {
                'content-type': 'application/json',
                authorization: `Bearer ${savedKey}`,
              },
              body: JSON.stringify({ models }),
            });
            await load();
          } catch (e) {
            setError(e && e.message ? e.message : String(e));
            await load();
          }
        }, 350);
      }

      // cleanup the debounce timer on unmount
      useEffect(() => () => {
        if (moveTimer.current) clearTimeout(moveTimer.current);
      }, []);

      function moveDraft(index, dir) {
        const next = draftModels.slice();
        const j = index + dir;
        if (j < 0 || j >= next.length) return;
        const t = next[index];
        next[index] = next[j];
        next[j] = t;
        setDraftModels(next);
      }

      // HTML5 drag & drop for the draft chain (local-only until saved).
      // A ref survives re-renders mid-drag; a plain variable would reset.
      const dragFrom = useRef(-1);

      function draftDragStart(e, index) {
        dragFrom.current = index;
        try {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', String(index));
        } catch {
          /* some webviews restrict dataTransfer; dragFrom still works */
        }
      }

      function draftDragOver(e, index) {
        if (dragFrom.current < 0 || index === dragFrom.current) return;
        e.preventDefault();
        try {
          e.dataTransfer.dropEffect = 'move';
        } catch {
          /* optional */
        }
        // Skip the state write when unchanged: a re-render mid-drag must
        // never shift layout under the cursor, or the drop is cancelled.
        if (dragOver !== index) setDragOver(index);
      }

      function draftDrop(e, index) {
        e.preventDefault();
        setDragOver(-1);
        const from = dragFrom.current;
        dragFrom.current = -1;
        if (from < 0 || from === index) return;
        const next = draftModels.slice();
        const [item] = next.splice(from, 1);
        // Removing the dragged row already shifted every row below it up
        // one slot, so the drop target's current index IS the landing slot
        // in both directions (the classic +/-1 trap).
        next.splice(index, 0, item);
        setDraftModels(next);
      }

      function draftDragEnd() {
        dragFrom.current = -1;
        setDragOver(-1);
      }

      // ---------------- docs (bundled guide) ----------------

      async function toggleDocs() {
        const next = !docsOpen;
        setDocsOpen(next);
        if (next && !docsText && !docsLoading) {
          setDocsLoading(true);
          try {
            // /docs is static bundled content (no config inside), served
            // outside the auth fence: works on masked and unmasked views.
            const data = await fetchJson(BASE + '/docs');
            setDocsText(markdownToText(data.markdown));
          } catch (e) {
            setError(e && e.message ? e.message : String(e));
            setDocsOpen(false);
          } finally {
            setDocsLoading(false);
          }
        }
      }

      // ---------------- self update ----------------

      async function checkUpdate() {
        setChecking(true);
        setError('');
        try {
          const data = await fetchJson(BASE + '/admin/update/check', {
            method: 'POST',
            headers: { authorization: `Bearer ${savedKey}` },
          });
          setUpdate(data.update);
        } catch (e) {
          setError(e && e.message ? e.message : String(e));
        } finally {
          setChecking(false);
        }
      }

      async function startUpgrade() {
        if (typeof globalThis !== 'undefined' && typeof globalThis.confirm === 'function') {
          if (!globalThis.confirm('立即升级到新版本？升级期间当前请求可能中断。')) return;
        }
        setError('');
        try {
          const data = await fetchJson(BASE + '/admin/update', {
            method: 'POST',
            headers: { authorization: `Bearer ${savedKey}` },
          });
          setUpdate(data.update);
          if (!data.ok) setError(data.reason || 'upgrade refused');
        } catch (e) {
          setError(e && e.message ? e.message : String(e));
        }
      }

      // ---------------- copy helpers ----------------

      function copyText(label, value) {
        try {
          const nav = typeof globalThis !== 'undefined' ? globalThis.navigator : undefined;
          if (nav && nav.clipboard && nav.clipboard.writeText) {
            nav.clipboard.writeText(value).then(
              () => {
                setCopied(label);
                setTimeout(() => setCopied(''), 1500);
              },
              () => setError('复制失败 / copy failed'),
            );
            return;
          }
        } catch {
          /* fall through */
        }
        setError('当前环境不支持剪贴板');
      }

      // ---------------- visibility ----------------

      function providerModels(pid) {
        const p = providers.find((x) => x.id === pid);
        return p && Array.isArray(p.models) ? p.models : [];
      }

      function isChecked(pid, mid) {
        const v = visibility[pid];
        if (v === undefined) return true;
        return v.includes(mid);
      }

      /** "名称 (id)" for places where the user has to match a route by eye. */
      function routeDisplay(id) {
        if (!id) return '';
        const r = routes.find((x) => x.id === id);
        if (!r) return id;
        return `${r.name || r.id} (${r.id})`;
      }

      // 1.0.5 filter box: display-layer only. Checked state is untouched by
      // filtering; bulk buttons act on the filtered subset of one provider.
      function filterMatches(m) {
        const q = modelFilter.trim().toLowerCase();
        if (!q) return true;
        const label = String(m.name || m.id || '').toLowerCase();
        return label.includes(q) || String(m.id || '').toLowerCase().includes(q);
      }

      function visibleModelsFor(pid) {
        return providerModels(pid).filter(filterMatches);
      }

      function setProviderSelection(pid, selected) {
        const all = providerModels(pid).map((m) => m.id);
        const next = { ...visibility };
        if (selected.length >= all.length) {
          delete next[pid];
        } else {
          next[pid] = selected;
        }
        setVisibility(next);
        setVisMsg('');
      }

      function toggleModel(pid, mid) {
        const all = providerModels(pid).map((m) => m.id);
        const current = visibility[pid] === undefined ? [...all] : [...visibility[pid]];
        const next = current.includes(mid)
          ? current.filter((x) => x !== mid)
          : [...current, mid];
        setProviderSelection(pid, next);
      }

      // Bulk ops respect the filter: union with the untouched hidden ids, so
      // "select all" while filtered = keep hidden checks + add visible ones.
      function bulkProviderSelection(pid, mode) {
        const all = providerModels(pid).map((m) => m.id);
        const visibleIds = new Set(visibleModelsFor(pid).map((m) => m.id));
        if (!visibleIds.size) return;
        const current = visibility[pid] === undefined ? new Set(all) : new Set(visibility[pid]);
        let next;
        if (mode === 'all') {
          // Filter-aware: select-all only adds the models currently shown by
          // the filter, mirroring 反选/清空 semantics.
          next = new Set(current);
          for (const id of visibleIds) next.add(id);
        } else if (mode === 'clear') {
          next = new Set([...current].filter((id) => !visibleIds.has(id)));
        } else {
          next = new Set(current);
          for (const id of all) {
            if (!visibleIds.has(id)) continue;
            if (next.has(id)) next.delete(id);
            else next.add(id);
          }
        }
        setProviderSelection(pid, [...next]);
      }

      function showAllModels() {
        // Filter-aware: with a query active, only the matching models become
        // visible (same scope as 反选/清空); without a query, show everything.
        const active = modelFilter.trim() !== '';
        if (!active) {
          setVisibility({});
          setVisMsg('');
          return;
        }
        const next = { ...visibility };
        for (const p of providers) {
          const shown = visibleModelsFor(p.id).map((m) => m.id);
          if (!shown.length) continue;
          const all = providerModels(p.id).map((m) => m.id);
          const current = visibility[p.id] === undefined ? all : visibility[p.id];
          const merged = new Set(current);
          for (const id of shown) merged.add(id);
          if (merged.size >= all.length) delete next[p.id];
          else next[p.id] = [...merged];
        }
        setVisibility(next);
        setVisMsg('');
      }

      // Mirror of showAllModels: with a filter active, hide only the matching
      // models; without one, collapse every provider to an empty list.
      function hideAllModels() {
        const active = modelFilter.trim() !== '';
        if (!active) {
          const next = {};
          for (const p of providers) next[p.id] = [];
          setVisibility(next);
          setVisMsg('');
          return;
        }
        const next = { ...visibility };
        for (const p of providers) {
          const shown = visibleModelsFor(p.id).map((m) => m.id);
          if (!shown.length) continue;
          const all = providerModels(p.id).map((m) => m.id);
          const current = visibility[p.id] === undefined ? all : visibility[p.id];
          const hide = new Set(shown);
          next[p.id] = current.filter((id) => !hide.has(id));
        }
        setVisibility(next);
        setVisMsg('');
      }

      function normalizeVisibility() {
        const out = {};
        for (const p of providers) {
          const v = visibility[p.id];
          if (v === undefined) continue;
          out[p.id] = Array.isArray(v) ? v : [];
        }
        return out;
      }

      // 1.0.5 split saves: each block submits only its own fields.
      async function saveGatewayBlock() {
        setSaving(true);
        setError('');
        setGatewayMsg('');
        try {
          const body = {
            debugLog,
            settings: {
              defaultTimeoutMs: Number(settingsDraft.defaultTimeoutMs) || 60000,
              maxRetryPerModel: Number(settingsDraft.maxRetryPerModel) || 0,
              failureCooldownMs: Number(settingsDraft.failureCooldownMs) || 0,
            },
          };
          const k = keyDraft.trim();
          if (k) body.gatewayKey = k;
          await fetchJson(BASE + '/admin/settings', {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              authorization: `Bearer ${savedKey}`,
            },
            body: JSON.stringify(body),
          });
          setGatewayMsg('已保存 / saved');
          setTimeout(() => setGatewayMsg(''), 2000);
          await load();
        } catch (e) {
          setGatewayMsg('失败：' + (e && e.message ? e.message : String(e)));
        } finally {
          setSaving(false);
        }
      }

      async function saveVisibilityBlock() {
        setSaving(true);
        setError('');
        setVisMsg('');
        try {
          await fetchJson(BASE + '/admin/settings', {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              authorization: `Bearer ${savedKey}`,
            },
            body: JSON.stringify({ modelVisibility: normalizeVisibility() }),
          });
          setVisMsg('已保存 / saved');
          setTimeout(() => setVisMsg(''), 2000);
        } catch (e) {
          setVisMsg('失败：' + (e && e.message ? e.message : String(e)));
        } finally {
          setSaving(false);
        }
      }

      // ----- debug log viewer -----
      async function loadDebugLog() {
        setDebugLoading(true);
        setDebugMsg('');
        try {
          const data = await fetchJson(BASE + '/admin/debuglog?limit=200', {
            headers: { authorization: `Bearer ${savedKey}` },
          });
          setDebugEntries(Array.isArray(data.entries) ? data.entries : []);
          setDebugLog(data.enabled === true);
        } catch (e) {
          setDebugMsg('读取失败：' + (e && e.message ? e.message : String(e)));
        } finally {
          setDebugLoading(false);
        }
      }

      async function clearDebugLog() {
        setDebugLoading(true);
        try {
          await fetchJson(BASE + '/admin/debuglog', {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              authorization: `Bearer ${savedKey}`,
            },
            body: JSON.stringify({ clear: true }),
          });
          setDebugEntries([]);
          setDebugMsg('已清空 / cleared');
          setTimeout(() => setDebugMsg(''), 2000);
        } catch (e) {
          setDebugMsg('清空失败：' + (e && e.message ? e.message : String(e)));
        } finally {
          setDebugLoading(false);
        }
      }

      // One compact line per entry: time + event + the fields that matter.
      function debugLine(e) {
        const t = (e.ts || '').slice(11, 23);
        const ev = e.ev || e.raw || '?';
        const bits = [];
        if (e.route) bits.push(e.route);
        if (e.model) bits.push(e.model);
        if (e.ev === 'request') {
          bits.push(`msgs=${e.msgCount} chars=${e.chars} maxTok=${e.maxTokens ?? '-'} tools=${e.tools} stream=${e.stream ? 'y' : 'n'} timeout=${e.timeoutBudgetMs}ms`);
        } else if (e.ev === 'attempt-fail') {
          bits.push(`#${e.attempt} ${e.durationMs}ms${e.firstTokenMs != null ? ` 首token=${e.firstTokenMs}ms` : ''}${e.hitTimeout ? ' ⏱超时' : ''}${e.emittedSomething ? ' 已出字' : ''} → ${e.error || ''}`);
        } else if (e.ev === 'first-token') {
          bits.push(`${e.firstTokenMs}ms`);
        } else if (e.ev === 'attempt-ok') {
          bits.push(`#${e.attempt} ${e.durationMs}ms${e.outChars != null ? ` 出${e.outChars}字` : ''}`);
        } else if (e.ev === 'skip-cooling') {
          bits.push(`冷却中 剩${Math.ceil((e.cooldownLeftMs || 0) / 1000)}s`);
        } else if (e.ev === 'cooldown-set') {
          bits.push(`冷却 ${Math.ceil((e.cooldownMs || 0) / 1000)}s`);
        } else if (e.ev === 'route-exhausted') {
          bits.push((e.errors || []).join(' | ').slice(0, 200));
        } else if (e.ev === 'request-ok') {
          bits.push(`${e.durationMs}ms${e.outChars != null ? ` 出${e.outChars}字` : ''}${e.toolCalls ? ` 工具${e.toolCalls}` : ''}${e.buffered ? ' [非流式]' : ''}`);
        } else if (e.ev === 'request-fail') {
          bits.push(`${e.durationMs}ms → ${e.error || ''}`);
        } else if (e.ev === 'client-abort') {
          bits.push(`客户端中断 ${e.durationMs}ms`);
        }
        return `${t} ${ev}${bits.length ? '  ' + bits.join('  ') : ''}`;
      }

      if (view === 'summary') {
        return h(
          'span',
          { style: styles.muted },
          `${routes.length} 个降级路由组 / fallback route groups`,
        );
      }

      const header = h(
        'button',
        {
          type: 'button',
          onClick: () => setOpen((v) => !v),
          style: {
            display: 'flex',
            width: '100%',
            alignItems: 'center',
            justifyContent: 'space-between',
            background: 'transparent',
            border: 'none',
            color: 'inherit',
            cursor: 'pointer',
            padding: '4px 0',
            fontSize: 14,
            fontWeight: 600,
          },
          'aria-expanded': open,
        },
        h('span', null, '模型路由网关 / Model Router Gateway'),
        h('span', { style: { opacity: 0.6, fontSize: 12 } }, open ? '收起' : '展开'),
      );

      if (!open) return h('div', { style: styles.page }, header);

      if (loading) {
        return h('div', { style: styles.page }, header, h('div', { style: styles.muted }, '加载中…'));
      }

      return h(
        'div', { style: styles.page },
        header,
        error
          ? h('div', { style: { color: '#dc2626', fontSize: 13, margin: '6px 0' } }, error)
          : null,

        // -------- one-line context (the host plugin page keeps the full guide) --------
        h('div', { style: { ...styles.muted, marginTop: 6 } },
          '给 DSH 的全部模型做顺序降级路由，经 OpenAI 兼容网关暴露给外部客户端。'),

        // -------- sidebar navigation toggle (settings page is the default home) --------
        !showNavToggle
          ? null
          : h('div', { style: { ...styles.card, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 } },
          h('div', null,
            h('div', { style: { fontWeight: 600, fontSize: 13 } }, '在侧边导航中显示 / Show in sidebar'),
            h('div', { style: styles.muted }, '点击开启后，入口会固定在左侧导航栏；关闭后仅保留在设置页。'),
          ),
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 } },
            navMsg ? h('span', { style: styles.muted }, navMsg) : null,
            h('button', { type: 'button', onClick: toggleNav, style: styles.btn }, navEnabled ? '关闭导航' : '开启导航'),
          ),
        ),

        // -------- extra gateway keys (optional scopes) --------
        h('div', { style: styles.card },
          h('div', { style: { fontWeight: 600 } }, '更多 Key / Additional keys'),
          h('div', { style: styles.muted },
            '默认 Key 始终可用（全量）。这里可以添加更多 Key：作用域选“全部”即平权 Key；选某个路由则该 Key 只能看到并调用该路由。'),
          (keysDraft || []).map((k, i) =>
            h('div', { key: i, style: { ...styles.row, marginTop: 6, alignItems: 'center' } },
              h('span', { style: { fontWeight: 600, minWidth: 70 } }, k.name || 'key'),
              h('span', { style: { ...styles.muted, flex: 1 } }, k.route ? `仅路由 ${routeDisplay(k.route)}` : '全部路由'),
              h('span', { style: { ...styles.muted, fontFamily: 'monospace', maxWidth: 160, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: k.key },
                k.key.slice(0, 10) + '…'),
              h('button', {
                type: 'button',
                style: styles.btn,
                onClick: () => setKeysDraft(keysDraft.filter((_, j) => j !== i)),
              }, '删除'),
            ),
          ),
          h('div', { style: { ...styles.row, marginTop: 8, alignItems: 'center' } },
            h('input', {
              value: keyName,
              onChange: (e) => setKeyName(e.target.value),
              placeholder: '名称（如 手机）',
              style: { ...styles.input, width: 110 },
            }),
            h('select', {
              value: keyRoute,
              onChange: (e) => setKeyRoute(e.target.value),
              style: { ...styles.input, width: 130 },
            },
              h('option', { value: '' }, '全部路由'),
              routes.map((r) => h('option', { key: r.id, value: r.id }, `${r.name || r.id} (${r.id})`)),
            ),
            h('input', {
              value: keyValue,
              onChange: (e) => setKeyValue(e.target.value),
              placeholder: 'Key 值（留空自动生成）',
              style: { ...styles.input, flex: 1, fontFamily: 'monospace' },
            }),
            h('button', { type: 'button', style: styles.btn, onClick: addKeyRow }, '添加'),
          ),
          h('div', { style: { ...styles.row, marginTop: 8, alignItems: 'center' } },
            h('button', { type: 'button', style: styles.btnPrimary || styles.btn, onClick: saveKeys }, '保存 Key 列表'),
            keysMsg ? h('span', { style: styles.muted }, keysMsg) : null,
          ),
        ),

        // -------- gateway (collapsible, self-contained save) --------
        h('div', { style: styles.card },
          h('div', {
            style: { ...styles.providerHeader, borderBottom: gatewayOpen ? styles.providerHeader.borderBottom : 'none' },
            onClick: () => setGatewayOpen((v) => !v),
          },
            h('div', { style: { fontWeight: 600 } }, '网关地址与 Key / Gateway URL & Key'),
            h('span', { style: styles.muted }, gatewayOpen ? '收起' : '展开'),
          ),
          gatewayOpen
            ? h('div', null,
          h('div', { style: styles.label }, 'BaseURL'),
          h('div', { style: styles.row },
            h('input', { readOnly: true, value: phoneBase, style: { ...styles.input, flex: 1 } }),
            h('button', { type: 'button', style: styles.btn, onClick: () => copyText('base', phoneBase) }, copied === 'base' ? '已复制' : '复制'),
          ),
          publicPort > 0 && lanIp
            ? h('div', { style: { ...styles.muted, marginTop: 4 } },
                `本机调试 / local: http://127.0.0.1:${publicPort}/v1`)
            : null,
          h('div', { style: { ...styles.label, marginTop: 8 } },
            '外部访问 Key（可自定义，任意字符串） / Gateway key (any string)'),
          h('div', { style: styles.row },
            h('input', {
              value: masked ? '' : keyDraft,
              onChange: (e) => setKeyDraft(e.target.value),
              disabled: masked,
              placeholder: masked
                ? '••••（匿名视图，无法查看/修改）'
                : 'sk-... or any string',
              style: { ...styles.input, flex: 1, minWidth: 200 },
            }),
            masked || !savedKey
              ? null
              : h('button', { type: 'button', style: styles.btn, onClick: () => copyText('key', savedKey) }, copied === 'key' ? '已复制' : '复制当前'),
          ),
          h('div', { style: { ...styles.muted, marginTop: 6 } },
            masked
              ? '当前为受限视图：完整 Key 与编辑功能只在 DSH 本机或已登录会话中开放。'
              : '客户端填 BaseURL + Key（Authorization: Bearer <Key>），改完点本块的"保存本块"。'),
          // -------- advanced knobs --------
          masked
            ? null
            : h('div', { style: { fontWeight: 600, margin: '12px 0 6px' } }, '高级设置 / Advanced'),
          masked
            ? null
            : h('div', { style: styles.row },
            h('div', { style: { flex: 1, minWidth: 150 } },
              h('div', { style: styles.label }, '单模型超时(ms) / Timeout'),
              h('input', {
                type: 'number',
                min: 1000,
                value: settingsDraft.defaultTimeoutMs,
                onChange: (e) => setSettingsDraft({ ...settingsDraft, defaultTimeoutMs: e.target.value }),
                style: styles.input,
              }),
            ),
            h('div', { style: { flex: 1, minWidth: 150 } },
              h('div', { style: styles.label }, '每模型重试 / Retry'),
              h('input', {
                type: 'number',
                min: 0,
                max: 5,
                value: settingsDraft.maxRetryPerModel,
                onChange: (e) => setSettingsDraft({ ...settingsDraft, maxRetryPerModel: e.target.value }),
                style: styles.input,
              }),
            ),
            h('div', { style: { flex: 1, minWidth: 150 } },
              h('div', { style: styles.label }, '失败冷却(ms) / Cooldown'),
              h('input', {
                type: 'number',
                min: 0,
                value: settingsDraft.failureCooldownMs,
                onChange: (e) => setSettingsDraft({ ...settingsDraft, failureCooldownMs: e.target.value }),
                style: styles.input,
              }),
            ),
          ),
          h('div', { style: { ...styles.muted, marginTop: 6 } },
            '模型失败后在冷却期内被路由直接跳过，不再浪费超时等待；0=关闭冷却。'),
          // ----- debug log toggle + viewer -----
          masked
            ? null
            : h('div', { style: { ...styles.row, marginTop: 12, alignItems: 'center' } },
                h('label', { style: { ...styles.row, alignItems: 'center', cursor: 'pointer', flex: 1, minWidth: 220 } },
                  h('input', {
                    type: 'checkbox',
                    checked: debugLog,
                    onChange: (e) => setDebugLog(e.target.checked),
                    style: { marginRight: 6 },
                  }),
                  h('span', { style: { fontSize: 13 } }, '调试日志 / Debug log'),
                ),
                h('button', {
                  type: 'button',
                  style: styles.btn,
                  onClick: () => {
                    const next = !debugOpen;
                    setDebugOpen(next);
                    if (next) loadDebugLog();
                  },
                }, debugOpen ? '收起日志' : '查看日志'),
                h('button', {
                  type: 'button',
                  style: styles.btn,
                  onClick: clearDebugLog,
                  disabled: debugLoading,
                }, '清空'),
                debugMsg ? h('span', { style: { fontSize: 12, color: debugMsg.startsWith('失败') ? '#dc2626' : '#059669' } }, debugMsg) : null,
              ),
          h('div', { style: { ...styles.muted, marginTop: 4 } },
            '开启后记录每个请求的调用形状（历史长度/超时预算/工具数）、路由每一环的尝试结果、首 token 延迟、超时与降级原因。改动后需"保存本块"生效。'),
          debugLog && debugLogPath
            ? h('div', { style: { ...styles.muted, fontFamily: 'monospace', marginTop: 2, fontSize: 11, wordBreak: 'break-all' } },
                '完整文件: ' + debugLogPath + '（超 2MB 自动轮转为 .old）')
            : null,
          debugOpen
            ? h('div', {
                style: {
                  marginTop: 8, padding: 8, background: '#0b1021', color: '#c9d1d9',
                  borderRadius: 6, maxHeight: 360, overflowY: 'auto',
                  fontFamily: 'ui-monospace, monospace', fontSize: 12, lineHeight: '18px',
                  whiteSpace: 'pre-wrap', wordBreak: 'break-all',
                },
              },
                debugLoading
                  ? '加载中…'
                  : debugEntries.length === 0
                    ? (debugLog ? '暂无记录。发一个请求后再点"查看日志"。' : '日志未开启。勾选上方开关并保存后开始记录。')
                    : debugEntries.map((e, i) => h('div', { key: i, style: { borderBottom: '1px solid #1c2333', padding: '2px 0' } }, debugLine(e))),
              )
            : null,
          masked
            ? null
            : h('div', { style: { ...styles.row, marginTop: 10 } },
                h('button', {
                  type: 'button',
                  style: styles.btnPrimary,
                  onClick: saveGatewayBlock,
                  disabled: saving,
                }, saving ? '保存中…' : '保存本块（Key + 高级设置）'),
                gatewayMsg
                  ? h('span', { style: { fontSize: 12, color: gatewayMsg.startsWith('失败') ? '#dc2626' : '#059669' } }, gatewayMsg)
                  : null,
              ),
            )
            : null,
        ),

        // -------- routes --------
        h('div', { style: { fontWeight: 600, margin: '8px 0 6px' } }, '路由组 / Route groups'),
        routes.length === 0
          ? h('div', { style: styles.muted }, '暂无路由组，请在下方新建。')
          : routes.map((route) =>
              h('div', { key: route.id, style: styles.card },
                h('div', { style: { ...styles.row, justifyContent: 'space-between' } },
                  h('div', null,
                    h('div', { style: { fontWeight: 600 } }, route.name || route.id),
                    h('div', { style: { ...styles.muted, fontFamily: 'monospace', marginTop: 2 } }, `ID: ${route.id}`),
                    h('div', { style: styles.muted },
                      `${route.enabled === false ? '已禁用' : '运行中'} · ${(route.models || []).length} 个模型${route.strategy === 'round-robin' ? ' · 轮询' : ''}`),
                  ),
                  h('div', { style: styles.row },
                    h('button', {
                      type: 'button',
                      style: styles.btn,
                      onClick: () => copyText('route:' + route.id, route.id),
                    }, copied === 'route:' + route.id ? '已复制' : '复制 ID'),
                    masked
                      ? null
                      : h('button', { type: 'button', style: styles.btn, onClick: () => startEdit(route) }, '编辑'),
                    masked
                      ? null
                      : h('button', {
                          type: 'button',
                          style: styles.btn,
                          onClick: () => toggleRoute(route),
                        }, route.enabled === false ? '启用' : '禁用'),
                    masked
                      ? null
                      : h('button', { type: 'button', style: styles.btnDanger, onClick: () => removeRoute(route) }, '删除'),
                  ),
                ),
                h('div', { style: { marginTop: 6, flexWrap: 'wrap' } },
                  (route.models || []).map((m, i) => {
                    const key = `${m.provider}/${m.model}`;
                    const cooling = (cooldowns || []).find((c) => c.model === key);
                    const last = i === (route.models || []).length - 1;
                    return h('span', {
                      key: i,
                      style: {
                        ...styles.chipBig,
                        ...(cooling ? { background: 'rgba(220,38,38,0.12)', color: '#dc2626' } : {}),
                      },
                      title: cooling ? `冷却中 ${cooling.remainingSec}s` : key,
                    }, [
                      `${i + 1}. ${modelLabel(providerNames, modelNames, m.provider, m.model)}${cooling ? ` ⏳${cooling.remainingSec}s` : ''}`,
                      masked || i === 0
                        ? null
                        : h('button', {
                            type: 'button',
                            'aria-label': '上移',
                            title: '上移',
                            onClick: (e) => { e.stopPropagation(); moveRouteModel(route, i, -1); },
                            style: styles.orderBtn,
                          }, '↑'),
                      masked || last
                        ? null
                        : h('button', {
                            type: 'button',
                            'aria-label': '下移',
                            title: '下移',
                            onClick: (e) => { e.stopPropagation(); moveRouteModel(route, i, 1); },
                            style: styles.orderBtn,
                          }, '↓'),
                    ]);
                  }),
                ),
              ),
            ),

        // -------- new / edit route (both entries coexist, 1.0.5) --------
        h('div', {
          ref: editFormRef,
          style: {
            ...(editing ? styles.editingCard : styles.card),
            marginTop: 12,
            display: masked ? 'none' : 'block',
          },
        },
          h('div', { style: { ...styles.row, justifyContent: 'space-between' } },
            // Two always-visible entries: clicking one switches the form mode
            // instead of hiding the other (the old single header made "create"
            // vanish the moment you edited anything).
            h('div', { style: styles.row },
              h('button', {
                type: 'button',
                style: editing ? styles.btn : styles.btnPrimary,
                onClick: startCreate,
              }, '新建'),
              editing
                ? h('button', { type: 'button', style: styles.btnPrimary, disabled: true },
                    `编辑中：${editing.name || editing.id}`)
                : null,
            ),
            h('span', { style: styles.muted }, formOpen ? '收起' : '展开'),
          ),
          h('div', {
            style: { ...styles.providerHeader, borderBottom: 'none', cursor: 'pointer' },
            onClick: () => setFormOpen((v) => !v),
          },
            h('div', { style: styles.muted },
              formOpen
                ? editing
                  ? '表单展开中（改动点“保存”才生效，“取消编辑”回到新建）'
                  : '表单展开中'
                : '点此处展开表单'),
          ),
          formError
            ? h('div', { style: { color: '#dc2626', fontSize: 13, margin: '4px 0' } }, formError)
            : null,
          formOpen
            ? h('div', null,
          h('div', { style: styles.label },
            editing ? 'ID（创建后不可修改，手机端以此寻址） / ID (fixed after create)' : 'ID（必填，手机端 model 字段填它） / ID (required, clients address this route by it)'),
          h('input', {
            value: draftId,
            readOnly: !!editing,
            onChange: (e) => setDraftId(e.target.value),
            placeholder: '例如：default / fast / coding',
            style: { ...styles.input, ...(editing ? { opacity: 0.6 } : {}) },
          }),
          h('div', { style: { ...styles.label, marginTop: 10 } }, '名称 / Name'),
          h('input', {
            value: draftName,
            onChange: (e) => setDraftName(e.target.value),
            placeholder: '例如：默认降级路由',
            style: styles.input,
          }),
          h('label', {
            style: { display: 'flex', alignItems: 'flex-start', gap: 8, marginTop: 10, cursor: 'pointer' },
          },
            h('input', {
              type: 'checkbox',
              checked: draftStrategy === 'round-robin',
              onChange: (e) => setDraftStrategy(e.target.checked ? 'round-robin' : 'fallback'),
              style: { marginTop: 2 },
            }),
            h('span', null,
              h('span', { style: { fontSize: 13 } }, '轮询负载均衡 / Round-robin'),
              h('span', { style: { ...styles.muted, display: 'block', marginTop: 2 } },
                '每次请求轮换起始模型；失败仍按顺序降级。默认关闭（固定从第一个开始）。'),
            ),
          ),
          h('div', { style: { ...styles.label, marginTop: 10 } },
            '模型序列（按顺序尝试，失败自动切换下一个；拖 ⠿ 或点箭头调序）/ Ordered fallback chain (drag ⠿ or use arrows)'),
          draftModels.map((m, i) =>
            h('div', {
              key: i,
              draggable: true,
              onDragStart: (e) => draftDragStart(e, i),
              onDragOver: (e) => draftDragOver(e, i),
              onDrop: (e) => draftDrop(e, i),
              onDragEnd: draftDragEnd,
              style: {
                ...styles.row,
                marginBottom: 6,
                padding: dragOver === i ? '0 0 0 0' : undefined,
                borderTop: dragOver === i && i < dragFrom.current ? '2px solid #4f46e5' : '2px solid transparent',
                borderBottom: dragOver === i && dragFrom.current >= 0 && i > dragFrom.current ? '2px solid #4f46e5' : undefined,
              },
            },
              h('span', { style: styles.dragHandle, title: '拖动排序' }, '⠿'),
              h('select', {
                value: m.provider,
                onChange: (e) => {
                  const next = draftModels.slice();
                  next[i] = { ...next[i], provider: e.target.value, model: '' };
                  setDraftModels(next);
                },
                style: { ...styles.input, flex: 1 },
              },
                h('option', { value: '' }, '选择提供商 / provider'),
                providers.map((p) => h('option', { key: p.id, value: p.id }, p.name || p.id)),
                m.provider && !providers.some((p) => p.id === m.provider)
                  ? h('option', { value: m.provider }, m.provider)
                  : null,
              ),
              h('select', {
                value: m.model,
                onChange: (e) => {
                  const next = draftModels.slice();
                  next[i] = { ...next[i], model: e.target.value };
                  setDraftModels(next);
                },
                style: { ...styles.input, flex: 1 },
              },
                h('option', { value: '' }, '选择模型 / model'),
                providerModels(m.provider).map((mm) =>
                  h('option', { key: mm.id, value: mm.id }, mm.name || mm.id),
                ),
                m.model && !providerModels(m.provider).some((mm) => mm.id === m.model)
                  ? h('option', { value: m.model }, m.model)
                  : null,
              ),
              i === 0
                ? null
                : h('button', {
                    type: 'button',
                    style: styles.btn,
                    'aria-label': '上移',
                    title: '上移',
                    onClick: () => moveDraft(i, -1),
                  }, '↑'),
              i === draftModels.length - 1
                ? null
                : h('button', {
                    type: 'button',
                    style: styles.btn,
                    'aria-label': '下移',
                    title: '下移',
                    onClick: () => moveDraft(i, 1),
                  }, '↓'),
              h('button', {
                type: 'button',
                style: styles.btn,
                onClick: () => {
                  const next = draftModels.filter((_, idx) => idx !== i);
                  setDraftModels(next.length ? next : [{ provider: '', model: '' }]);
                },
              }, '移除'),
            ),
          ),
          h('div', { style: { ...styles.row, marginTop: 8 } },
            h('button', {
              type: 'button',
              style: styles.btn,
              onClick: () => setDraftModels(draftModels.concat([{ provider: '', model: '' }])),
            }, '添加模型'),
            h('button', { type: 'button', style: styles.btnPrimary, onClick: saveRoute }, editing ? '保存修改' : '创建路由组'),
            editing
              ? h('button', { type: 'button', style: styles.btn, onClick: resetDraft }, '取消编辑')
              : null,
          ),
            )
            : null,
        ),

        // -------- model visibility --------
        h('div', { style: { ...styles.card, marginTop: 12 } },
          h('div', { style: { ...styles.row, justifyContent: 'space-between' } },
            h('div', { style: { fontWeight: 600 } }, '对外展示的模型 / Visible models'),
            h('div', { style: styles.row },
              h('button', { type: 'button', style: styles.btn, onClick: showAllModels }, '全部显示'),
              h('button', { type: 'button', style: styles.btn, onClick: hideAllModels }, '全部隐藏'),
              masked
                ? null
                : h('button', {
                    type: 'button',
                    style: styles.btnPrimary,
                    onClick: saveVisibilityBlock,
                    disabled: saving,
                  }, saving ? '保存中…' : '保存本块（勾选）'),
              visMsg
                ? h('span', { style: { fontSize: 12, color: visMsg.startsWith('失败') ? '#dc2626' : '#059669' } }, visMsg)
                : null,
            ),
          ),
          h('div', { style: { ...styles.muted, marginTop: 4 } },
            '取消勾选的模型不会出现在外部拉取的模型列表里；路由组始终显示。'),
          masked
            ? null
            : h('div', { style: { ...styles.row, margin: '6px 0' } },
                h('input', {
                  value: modelFilter,
                  onChange: (e) => setModelFilter(e.target.value),
                  placeholder: '筛选模型（只影响显示；全选/反选/清空只作用于筛出的结果）',
                  style: { ...styles.input, flex: 1 },
                }),
                modelFilter
                  ? h('button', { type: 'button', style: styles.btn, onClick: () => setModelFilter('') }, '清除筛选')
                  : null,
              ),
          providers.map((p) => {
            const models = Array.isArray(p.models) ? p.models : [];
            const visible = models.filter(filterMatches);
            if (modelFilter.trim() && !visible.length) return null;
            const v = visibility[p.id];
            const selectedCount = v === undefined ? models.length : v.length;
            const filtering = !!modelFilter.trim();
            const isOpen = filtering ? true : !!expanded[p.id];
            return h('div', { key: p.id },
              h('div', {
                style: styles.providerHeader,
                onClick: () => setExpanded({ ...expanded, [p.id]: !isOpen }),
              },
                h('div', { style: { fontWeight: 500, fontSize: 13 } },
                  `${p.name || p.id}`,
                  h('span', { style: { ...styles.muted, marginLeft: 6 } },
                    filtering
                      ? `已选 ${selectedCount}/${models.length} · 筛出 ${visible.length}`
                      : `${selectedCount}/${models.length}`),
                ),
                h('span', { style: styles.muted }, filtering ? '筛选中' : isOpen ? '收起' : '展开'),
              ),
              isOpen
                ? h('div', null,
                    h('div', { style: { ...styles.row, marginTop: 6 } },
                      h('button', { type: 'button', style: styles.btn, onClick: () => bulkProviderSelection(p.id, 'all') }, '全选'),
                      h('button', { type: 'button', style: styles.btn, onClick: () => bulkProviderSelection(p.id, 'invert') }, '反选'),
                      h('button', { type: 'button', style: styles.btn, onClick: () => bulkProviderSelection(p.id, 'clear') }, '清空'),
                    ),
                    h('div', { style: styles.modelGrid },
                      visible.map((m) =>
                        h('label', { key: m.id, style: styles.check },
                          h('input', {
                            type: 'checkbox',
                            checked: isChecked(p.id, m.id),
                            onChange: () => toggleModel(p.id, m.id),
                          }),
                          h('span', null, m.name || m.id),
                        ),
                      ),
                    ),
                  )
                : null,
            );
          }),
        ),

        // -------- self update --------
        masked
          ? null
          : h('div', { style: { ...styles.card, marginTop: 12 } },
              h('div', { style: { ...styles.row, justifyContent: 'space-between' } },
                h('div', { style: { fontWeight: 600 } }, '插件更新 / Plugin update'),
                h('div', { style: styles.row },
                  h('span', { style: styles.muted },
                    update && update.current ? `v${update.current}` : 'v?'),
                  h('button', {
                    type: 'button',
                    style: styles.btn,
                    onClick: checkUpdate,
                    disabled: checking || (update && (update.phase === 'removing' || update.phase === 'installing')),
                  }, checking ? '检查中…' : '检查更新'),
                  update && update.available
                    ? h('button', {
                        type: 'button',
                        style: styles.btnPrimary,
                        onClick: startUpgrade,
                      }, `升级到 v${update.latest}`)
                    : null,
                ),
              ),
              update && update.latest && !update.available && update.phase === 'idle'
                ? h('div', { style: { ...styles.muted, marginTop: 6 } },
                    update.error ? `检查失败：${update.error}` : `已是最新版本（v${update.current}）`)
                : null,
              update && (update.phase === 'removing' || update.phase === 'installing')
                ? h('div', { style: { ...styles.muted, marginTop: 6, color: '#b45309' } },
                    `${update.message || '升级中'}… 请勿刷新页面`)
                : null,
              update && (update.phase === 'done' || update.phase === 'restart-required' || update.phase === 'failed' || update.phase === 'interrupted')
                ? h('div', { style: { ...styles.muted, marginTop: 6, color: update.phase === 'failed' || update.phase === 'interrupted' ? '#dc2626' : '#059669' } },
                    update.phase === 'restart-required'
                      ? `${update.message || '升级完成'}；需重启 DSH 后新代码生效。`
                      : update.message || '')
                : null,
            ),

        // -------- bottom call hint (docs moved to top) --------

        h('div', { style: { ...styles.muted, marginTop: 10 } },
          `调用 / Call: POST ${phoneBase}/chat/completions，model 填路由组 ID 或 provider:model。`),
      );
    }

    // Sidebar panel glyph (registered only while the optional entry is on).
    function NavIcon(size) {
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 2,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        },
        h('circle', { cx: 6, cy: 6, r: 2.2 }),
        h('circle', { cx: 18, cy: 18, r: 2.2 }),
        h('path', { d: 'M8 6h6a4 4 0 0 1 0 8H8a4 4 0 0 0 0 8h8' }),
      );
    }

    function createNavController(ctx) {
      let offs = [];
      const clear = () => {
        for (const off of offs) {
          try {
            if (typeof off === 'function') off();
          } catch {
            /* already disposed */
          }
        }
        offs = [];
      };
      const nav = {
        set(enabled) {
          if (enabled) {
            register();
          } else {
            clear();
            // Leaving the sidebar entry while its panel is open would strand the
            // main column on a removed panel; send the user back to conversation.
            try {
              const layout = typeof ctx.get === 'function' ? ctx.get('layout') : null;
              if (layout && typeof layout.selectPanel === 'function') layout.selectPanel(null);
            } catch {
              /* layout unavailable */
            }
          }
        },
      };
      const register = () => {
        clear();
        try {
          offs.push(
            ctx.slots.register(
              { name: 'main', key: NS, locale: NS, inject: () => ({ ctx }) },
              () =>
                h(
                  'div',
                  {
                    style: {
                      height: '100%',
                      overflowY: 'auto',
                      overscrollBehavior: 'contain',
                      boxSizing: 'border-box',
                      padding: '16px 16px 40px',
                    },
                  },
                  h(ModelRouterGatewayCard, { view: 'page', nav, showNavToggle: false }),
                ),
            ),
          );
        } catch {
          /* main seat unavailable in this build */
        }
        try {
          offs.push(
            ctx.slots.register(
              { name: 'sidebar.panellist', id: NS, order: 2, label: () => '模型路由', locale: NS, inject: () => ({ ctx }) },
              (owner = {}) => NavIcon(owner.size ?? 16),
            ),
          );
        } catch {
          /* panellist seat unavailable in this build */
        }
      };
      return nav;
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        // The management UI lives in a dedicated Settings page by default; the
        // plugin detail page is left to the host's own description/README.
        const nav = createNavController(ctx);
        try {
          ctx.slots.inject('settings.section', () =>
            ctx.slots.register(
              {
                name: 'settings.section',
                id: NS,
                order: 45,
                label: () => '模型路由网关 / Model Router',
                locale: NS,
                inject: () => ({ ctx }),
              },
              () => h(ModelRouterGatewayCard, { view: 'page', nav }),
            ),
          );
        } catch (e) {
          /* settings seat unavailable in this build */
        }
        // Restore the optional sidebar entry from persisted state.
        fetchJson(BASE + '/config')
          .then((data) => nav.set(!!(data && data.navEnabled === true)))
          .catch(() => {});
      },
    };
  },
});
