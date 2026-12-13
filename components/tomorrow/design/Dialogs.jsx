import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { ConfirmDialog, PromptDialog } from './index';

const DialogContext = createContext(null);

export function useDialog() {
  return useContext(DialogContext);
}

export function DialogProvider({ children }) {
  const [dialog, show] = useState(null);
  const pending = useRef(null);
  useEffect(() => () => {
    pending.current?.(null);
    pending.current = null;
  }, []);

  function ask(message, options = {}) {
    if (pending.current) return Promise.resolve(null);
    return new Promise(resolve => {
      pending.current = resolve;
      function settle(value) {
        if (pending.current !== resolve) return;
        pending.current = null;
        show(null);
        resolve(value);
      }
      const cancel = () => settle(null);
      show(options.input
        ? <PromptDialog title="改名旁聊" label={message} defaultValue={options.input.value}
            maxLength={options.input.limit} onSubmit={settle} onCancel={cancel}/>
        : <ConfirmDialog title="请确认操作" danger={options.danger} onConfirm={() => settle(true)}
            onCancel={cancel}>{message}</ConfirmDialog>);
    });
  }
  return <DialogContext.Provider value={ask}>{children}{dialog}</DialogContext.Provider>;
}
