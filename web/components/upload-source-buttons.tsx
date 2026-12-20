"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { supportsReceiptCapture } from "@/lib/receipt-capture-platform";
import { PUBLIC_IMPORT_ACCEPT, PUBLIC_IMPORT_EXTENSIONS } from "@/lib/import-format-policies";

export function UploadSourceButtons({
  onFiles,
  onCamera,
  onLibrary,
  cameraFirst = false,
  photoSettings,
}: {
  onFiles: () => void;
  onCamera: () => void;
  onLibrary: () => void;
  cameraFirst?: boolean;
  photoSettings?: ReactNode;
}) {
  const [cameraHelp, setCameraHelp] = useState(false);
  const [mobileSources, setMobileSources] = useState(false);
  useEffect(() => { setMobileSources(supportsReceiptCapture()); }, []);
  const files = ["files", "Choose files", onFiles] as const;
  const camera = ["camera", "Take photo", onCamera] as const;
  const library = ["library", "Photo library", onLibrary] as const;
  const mobileChoices = cameraFirst ? [camera, library, files] : [files, camera, library];
  const choices = mobileSources ? mobileChoices : [files];
  return (
    <>
      <div className="organize-upload-choices">
        {choices.map(([key, label, onClick]) => (
          <button
            key={key}
            className={`button button-secondary organize-upload-choice--${key}`}
            type="button"
            onClick={() => {
              setCameraHelp(key === "camera");
              onClick();
            }}
          >
            <img
              src={`/assets/organize/upload-${key}.svg?v=20261118`}
              alt=""
              width="56"
              height="56"
            />
            {label}
          </button>
        ))}
      </div>
      {cameraHelp ? (
        <p className="upload-camera-help" role="status">Camera didn’t open? Check permissions or choose a file.</p>
      ) : null}
      {mobileSources ? photoSettings : null}
    </>
  );
}
export function UploadSourcePicker({
  onSelect,
  cameraFirst = false,
}: {
  onSelect: (files: File[]) => void;
  cameraFirst?: boolean;
}) {
  const files = useRef<HTMLInputElement>(null),
    camera = useRef<HTMLInputElement>(null),
    library = useRef<HTMLInputElement>(null);
  const selected = (input: HTMLInputElement) => {
    const batch = Array.from(input.files ?? []);
    input.value = "";
    if (batch.length) onSelect(batch);
  };
  return (
    <>
      <input
        ref={files}
        className="hidden-file-input"
        hidden
        type="file"
        multiple
        accept={PUBLIC_IMPORT_ACCEPT}
        onChange={(e) => selected(e.currentTarget)}
      />
      <input
        ref={camera}
        className="hidden-file-input"
        hidden
        type="file"
        accept="image/*"
        capture="environment"
        onChange={(e) => selected(e.currentTarget)}
      />
      <input
        ref={library}
        className="hidden-file-input"
        hidden
        type="file"
        accept="image/*"
        multiple
        onChange={(e) => selected(e.currentTarget)}
      />
      <UploadSourceButtons
        cameraFirst={cameraFirst}
        onFiles={() => files.current?.click()}
        onCamera={() => camera.current?.click()}
        onLibrary={() => library.current?.click()}
      />
    </>
  );
}
export function UploadSecurityCopy() {
  return (
    <>
    <p className="upload-file-information">Password-protected PDFs are supported. Choose the PDF, then enter its password.</p>
    <details className="upload-file-information">
      <summary>File types and privacy</summary>
      <div>
        <p>{PUBLIC_IMPORT_EXTENSIONS.map((extension) => extension.slice(1).toUpperCase()).join(", ")}.</p>
        <p>Uploads are encrypted in transit. Clover never sells your data. <a href="/privacy-policy#automation">Privacy policy</a></p>
      </div>
    </details>
    </>
  );
}
