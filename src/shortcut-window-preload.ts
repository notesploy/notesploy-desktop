import { ipcRenderer } from 'electron';
import {
  connectShortcutForm,
  SHORTCUT_CANCEL_CHANNEL,
  SHORTCUT_TRY_CHANNEL,
  SHORTCUT_USE_CHANNEL,
} from './shortcut-window';

// Preload of the window that records the quick capture shortcut, and of nothing else. It drives
// the page's controls from the isolated world and exposes nothing to it. The main process checks
// the sender and the keys again.

window.addEventListener('DOMContentLoaded', () => {
  connectShortcutForm({
    platform: process.platform,
    tryKeys: (keys) => ipcRenderer.invoke(SHORTCUT_TRY_CHANNEL, keys),
    useKeys: (keys) => ipcRenderer.invoke(SHORTCUT_USE_CHANNEL, keys),
    cancel: () => ipcRenderer.send(SHORTCUT_CANCEL_CHANNEL),
  });
});
