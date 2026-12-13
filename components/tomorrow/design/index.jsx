"use client";

import React, { useEffect, useId, useLayoutEffect, useRef } from 'react';

export function Button({ tone = 'primary', type = 'button', ...props }) {
  return <button className="tm-button" type={type} data-tone={tone} {...props} />;
}

export function Card(props) {
  return <article className="tm-card" {...props} />;
}

export function Input({ label, error, id, ...props }) {
  const uid = useId();
  const field = id || uid;
  return <label className="tm-field" htmlFor={field}>
    {label}
    <input id={field} aria-invalid={!!error} aria-describedby={error ? field + '-error' : undefined} {...props} />
    {error && <small role="alert" id={field + '-error'}>{error}</small>}
  </label>;
}

export function Modal({ title, children, onClose }) {
  const ref = useRef(null);
  const id = useId();
  useLayoutEffect(() => {
    const dialog = ref.current;
    const trigger = document.activeElement;
    dialog.showModal();
    return () => {
      dialog.close();
      if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    };
  }, []);
  function wrapFocus(event) {
    if (event.key !== 'Tab') return;
    const controls = Array.from(ref.current.querySelectorAll(
      'button, a[href], input, select, textarea, summary, [tabindex]'
    )).filter(node => node.tabIndex >= 0 && !node.matches(':disabled') && node.getClientRects().length);
    const first = controls[0];
    const last = controls.at(-1);
    if (first && document.activeElement === (event.shiftKey ? first : last)) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    }
  }
  return <dialog onKeyDown={wrapFocus} className="tm-dialog"  ref={ref} aria-labelledby={id}
    onCancel={e => { e.preventDefault(); onClose(); }}>
    <header><h2 id={id}>{title}</h2><Button tone="quiet" onClick={onClose}>关闭</Button></header>
    {children}
  </dialog>;
}

export function Tabs({ label, items, value, onChange }) {
  const id = useId();
  function navigate(e, index) {
    const last = items.length - 1;
    const next = { ArrowLeft: index ? index - 1 : last, ArrowRight: index === last ? 0 : index + 1, Home: 0, End: last }[e.key];
    if (typeof next !== 'number') return;
    e.preventDefault();
    e.currentTarget.parentElement.children[next].focus();
    onChange(items[next].key);
  }
  return <>
    <div role="tablist" className="tm-tabs" aria-label={label}>
      {items.map(({ key, name }, i) => <button key={key} type="button" role="tab"
        id={id + '-tab-' + i} aria-controls={id + '-panel-' + i} aria-selected={key === value}
        tabIndex={key === value ? 0 : -1} onClick={() => onChange(key)}
        onKeyDown={e => navigate(e, i)}>{name}</button>)}
    </div>
    {items.map(({ key, content }, i) => <div key={key} role="tabpanel" tabIndex={0}
      id={id + '-panel-' + i} aria-labelledby={id + '-tab-' + i} hidden={key !== value}>
      {key === value && content}
    </div>)}
  </>;
}

export function Toast({ message, onDismiss }) {
  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => onDismiss(''), 4000);
    return () => clearTimeout(timer);
  }, [message, onDismiss]);
  return <div className="tm-toast" role="status" aria-atomic="true">{message}</div>;
}
