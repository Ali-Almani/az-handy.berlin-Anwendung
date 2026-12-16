import { useEffect, useRef, useState } from 'react';
import {
  getTicketQuestionConfigApi,
  saveTicketQuestionConfigApi
} from '../../services/whatsapp.service';
import { getSocket } from '../../services/socket';
import {
  customQuestions,
  hasQuestionConfigContent,
  loadQuestionConfig,
  normalizeQuestionConfig,
  saveQuestionConfig
} from './callcenterLeadData';

const RECENT_QUESTION_MS = 24 * 60 * 60 * 1000;

function customQuestionAge(id) {
  const stamp = parseInt(String(id || '').replace(/^cq-/, ''), 36);
  if (!Number.isFinite(stamp)) return Number.POSITIVE_INFINITY;
  return Date.now() - stamp;
}

function mergeUnsavedQuestions(remote, local) {
  const base = normalizeQuestionConfig(remote);
  const extra = normalizeQuestionConfig(local);
  const known = new Set(customQuestions(base).map((item) => item.id));
  const missing = customQuestions(extra).filter((item) => (
    item?.id
    && !known.has(item.id)
    && customQuestionAge(item.id) < RECENT_QUESTION_MS
  ));
  if (!missing.length) return null;
  const labels = { ...base.labels };
  const texts = { ...base.texts };
  const options = { ...base.options };
  for (const item of missing) {
    if (extra.labels?.[item.id]) labels[item.id] = { ...(labels[item.id] || {}), ...extra.labels[item.id] };
    if (extra.texts?.[item.id]) texts[item.id] = { ...(texts[item.id] || {}), ...extra.texts[item.id] };
    if (extra.options?.[item.id]) options[item.id] = extra.options[item.id];
  }
  const order = [...(base.order || [])];
  for (const item of missing) {
    if (!order.includes(item.id)) order.push(item.id);
  }
  return {
    ...base,
    custom: [...customQuestions(base), ...missing],
    labels,
    texts,
    options,
    order
  };
}

function applyConfig(raw, setConfig, lastSent) {
  const next = normalizeQuestionConfig(raw);
  saveQuestionConfig(next);
  lastSent.current = JSON.stringify(next);
  setConfig(next);
  return next;
}

export function useTicketQuestionConfig({ persist = false } = {}) {
  const [config, setConfig] = useState(() => loadQuestionConfig());
  const skipPersist = useRef(true);
  const lastSent = useRef(JSON.stringify(loadQuestionConfig()));
  const pendingSave = useRef(null);

  useEffect(() => {
    let on = true;
    skipPersist.current = true;
    getTicketQuestionConfigApi()
      .then((res) => {
        if (!on) return;
        const remote = res?.config;
        if (res?.empty) {
          const local = loadQuestionConfig();
          if (persist && hasQuestionConfigContent(local)) {
            return saveTicketQuestionConfigApi(local).then((saved) => {
              if (!on) return;
              applyConfig(saved?.config || local, setConfig, lastSent);
            });
          }
          return;
        }
        if (remote) {
          const merged = persist ? mergeUnsavedQuestions(remote, loadQuestionConfig()) : null;
          if (merged) {
            applyConfig(merged, setConfig, lastSent);
            return saveTicketQuestionConfigApi(merged).catch(() => {});
          }
          applyConfig(remote, setConfig, lastSent);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!on) return;
        window.setTimeout(() => {
          if (on) skipPersist.current = false;
        }, 80);
      });

    const socket = getSocket();
    const onUpdate = (payload) => {
      if (!payload?.config) return;
      skipPersist.current = true;
      applyConfig(payload.config, setConfig, lastSent);
      window.setTimeout(() => {
        skipPersist.current = false;
      }, 80);
    };
    socket?.on?.('ticketing:ticket-fields', onUpdate);
    return () => {
      on = false;
      socket?.off?.('ticketing:ticket-fields', onUpdate);
    };
  }, [persist]);

  useEffect(() => {
    const flush = () => {
      const pending = pendingSave.current;
      if (!persist || !pending) return;
      pendingSave.current = null;
      saveTicketQuestionConfigApi(pending).catch(() => {});
    };
    window.addEventListener('pagehide', flush);
    return () => window.removeEventListener('pagehide', flush);
  }, [persist]);

  useEffect(() => {
    saveQuestionConfig(config);
    if (skipPersist.current || !persist) return undefined;
    const encoded = JSON.stringify(config);
    if (encoded === lastSent.current) return undefined;
    pendingSave.current = config;
    const timer = window.setTimeout(() => {
      if (pendingSave.current !== config) return;
      pendingSave.current = null;
      lastSent.current = encoded;
      saveTicketQuestionConfigApi(config).catch(() => {});
    }, 200);
    return () => window.clearTimeout(timer);
  }, [config, persist]);

  return [config, setConfig];
}
