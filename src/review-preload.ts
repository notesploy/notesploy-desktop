import { ipcRenderer, type IpcRendererEvent } from 'electron';
import {
  connectReviewPage,
  REVIEW_REQUEST_CHANNEL,
  REVIEW_VIEW_CHANNEL,
  type ReviewView,
} from './review-page';
import { createZoomBubble } from './zoom-bubble';
import { ZOOM_CHANNEL, ZOOM_SHOWN_CHANNEL, type ZoomShown } from './zoom';

// Preload of the review window's own page only (see review-page.ts). It drives the page from the
// isolated world and exposes nothing to it. The main process checks the sender of every message.

window.addEventListener('DOMContentLoaded', () => {
  if (window.location.protocol !== 'data:') return;
  connectReviewPage({
    send: (request) => ipcRenderer.send(REVIEW_REQUEST_CHANNEL, request),
    onView: (show) =>
      ipcRenderer.on(
        REVIEW_VIEW_CHANNEL,
        (_event: IpcRendererEvent, view: ReviewView) => show(view),
      ),
  });
  const bubble = createZoomBubble((step) =>
    ipcRenderer.send(ZOOM_CHANNEL, step),
  );
  ipcRenderer.on(
    ZOOM_SHOWN_CHANNEL,
    (_event: IpcRendererEvent, shown: ZoomShown) => bubble.show(shown),
  );
});
