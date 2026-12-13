"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

type PageFileDropZoneProps = {
  enabled?: boolean;
  title?: string;
  subtitle?: string;
  illustration?: string;
  onFilesDropped: (files: File[]) => void;
};

const isFileDrag = (event: DragEvent) => {
  const transfer = event.dataTransfer;
  return Boolean(transfer && (
    transfer.files.length > 0 ||
    Array.from(transfer.types).includes("Files") ||
    Array.from(transfer.items ?? []).some((item) => item.kind === "file")
  ));
};

const isModalActive = () => {
  if (typeof document === "undefined") {
    return false;
  }

  return (
    document.body.hasAttribute("data-clover-import-modal-visible") ||
    document.body.hasAttribute("data-clover-import-modal-open") ||
    document.body.hasAttribute("data-clover-page-modal") ||
    Boolean(document.querySelector('.modal-backdrop--import-fullscreen, [role="dialog"][aria-modal="true"], dialog[open]'))
  );
};

export function PageFileDropZone({
  enabled = true,
  title = "Drop files anywhere",
  subtitle = "Clover will pick them up and start importing right away.",
  illustration = "/assets/mascots/velvet-statement.webp",
  onFilesDropped,
}: PageFileDropZoneProps) {
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    const image = new Image();
    image.decoding = "async";
    image.src = illustration;
  }, [illustration]);

  useEffect(() => {
    if (typeof document === "undefined") {
      return;
    }

    if (dragging) {
      document.body.dataset.cloverDropActive = "true";
    } else {
      delete document.body.dataset.cloverDropActive;
    }

    return () => {
      if (document.body.dataset.cloverDropActive === "true") {
        delete document.body.dataset.cloverDropActive;
      }
    };
  }, [dragging]);

  useEffect(() => {
    if (!enabled) {
      setDragging(false);
      return;
    }

    let dragDepth = 0;

    const handleDragEnter = (event: DragEvent) => {
      if (isModalActive()) {
        return;
      }

      if (!isFileDrag(event)) {
        return;
      }

      event.preventDefault();
      dragDepth += 1;
      setDragging(true);
    };

    const handleDragOver = (event: DragEvent) => {
      if (isModalActive()) {
        return;
      }

      if (!isFileDrag(event)) {
        return;
      }

      event.preventDefault();
      setDragging(true);
    };

    const handleDragLeave = (event: DragEvent) => {
      if (isModalActive()) {
        dragDepth = 0;
        setDragging(false);
        return;
      }

      // Some browsers clear the transfer data as the pointer leaves the window.
      if (!dragDepth && !isFileDrag(event)) return;

      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) {
        setDragging(false);
      }
      event.preventDefault();
    };

    const handleDrop = (event: DragEvent) => {
      if (isModalActive()) {
        dragDepth = 0;
        setDragging(false);
        return;
      }

      if (!isFileDrag(event)) {
        return;
      }

      event.preventDefault();
      dragDepth = 0;
      setDragging(false);
      delete document.body.dataset.cloverDropActive;
      const files = Array.from(event.dataTransfer?.files ?? []);
      if (files.length > 0) {
        onFilesDropped(files);
      }
    };

    const capture = true;

    document.addEventListener("dragenter", handleDragEnter, capture);
    document.addEventListener("dragover", handleDragOver, capture);
    document.addEventListener("dragleave", handleDragLeave, capture);
    document.addEventListener("drop", handleDrop, capture);
    return () => {
      document.removeEventListener("dragenter", handleDragEnter, capture);
      document.removeEventListener("dragover", handleDragOver, capture);
      document.removeEventListener("dragleave", handleDragLeave, capture);
      document.removeEventListener("drop", handleDrop, capture);
    };
  }, [enabled, onFilesDropped]);

  if (!enabled || !dragging) {
    return null;
  }

  const portalTarget = typeof document === "undefined" ? null : document.body;
  if (!portalTarget) {
    return null;
  }

  return createPortal(
    <div className="page-file-drop-zone" aria-hidden="true">
      <div className="page-file-drop-zone__frame" />
      <div className="page-file-drop-zone__corner page-file-drop-zone__corner--tl" />
      <div className="page-file-drop-zone__corner page-file-drop-zone__corner--tr" />
      <div className="page-file-drop-zone__corner page-file-drop-zone__corner--bl" />
      <div className="page-file-drop-zone__corner page-file-drop-zone__corner--br" />
      <div className="page-file-drop-zone__art" aria-hidden="true">
        <img src={illustration} alt="" loading="eager" fetchPriority="high" decoding="async" />
      </div>
      <div className="page-file-drop-zone__content">
        <p className="page-file-drop-zone__eyebrow">Upload files</p>
        <strong>{title}</strong>
        <span>{subtitle}</span>
      </div>
    </div>,
    portalTarget
  );
}
