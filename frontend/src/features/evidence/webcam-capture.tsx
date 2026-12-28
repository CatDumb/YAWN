"use client";

import { useEffect, useRef, useState } from "react";

import { languageFromDocument, messagesFor } from "../../lib/i18n";

type Problem = "denied" | "missing" | "busy" | "failed";

function problemOf(reason: unknown): Problem {
  const name =
    typeof reason === "object" && reason !== null && "name" in reason
      ? reason.name
      : "";
  if (name === "NotAllowedError" || name === "SecurityError") return "denied";
  if (name === "NotFoundError" || name === "OverconstrainedError")
    return "missing";
  if (name === "NotReadableError" || name === "AbortError") return "busy";
  return "failed";
}

function stop(stream: MediaStream | null) {
  stream?.getTracks().forEach((track) => track.stop());
}

/** Mount this only after an explicit click: mounting asks for the camera. */
export function WebcamCapture({
  busy,
  onAttach,
  onCancel,
  onPendingChange,
}: {
  busy: boolean;
  onAttach: (photo: Blob) => void;
  onCancel: () => void;
  /** Must be stable. True while a photo is taken but not attached. */
  onPendingChange: (pending: boolean) => void;
}) {
  const copy = messagesFor(languageFromDocument()).evidence;
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [ready, setReady] = useState(false);
  const [photo, setPhoto] = useState<{ blob: Blob; url: string } | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function start() {
      try {
        // Browsers leave mediaDevices out entirely on an insecure origin.
        if (!navigator.mediaDevices?.getUserMedia)
          throw { name: "NotFoundError" };
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { height: { ideal: 1080 }, width: { ideal: 1920 } },
        });
        // Permission can arrive after the user has closed the camera.
        if (cancelled) return stop(stream);
        streamRef.current = stream;
        stream.getVideoTracks()[0]?.addEventListener("ended", () => {
          if (cancelled || streamRef.current !== stream) return;
          stop(stream);
          streamRef.current = null;
          setProblem("failed");
        });
        if (videoRef.current) videoRef.current.srcObject = stream;
      } catch (reason) {
        if (!cancelled) setProblem(problemOf(reason));
      }
    }
    void start();
    return () => {
      cancelled = true;
      stop(streamRef.current);
      streamRef.current = null;
    };
  }, [attempt]);

  useEffect(() => {
    if (!photo) return;
    onPendingChange(true);
    return () => {
      URL.revokeObjectURL(photo.url);
      onPendingChange(false);
    };
  }, [photo, onPendingChange]);

  function capture() {
    const video = videoRef.current;
    if (!video) return;
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext("2d")?.drawImage(video, 0, 0);
    stop(streamRef.current);
    streamRef.current = null;
    canvas.toBlob(
      (blob) => {
        if (blob) setPhoto({ blob, url: URL.createObjectURL(blob) });
        else setProblem("failed");
      },
      "image/jpeg",
      0.9,
    );
  }

  function restart() {
    setPhoto(null);
    setProblem(null);
    setReady(false);
    setAttempt(attempt + 1);
  }

  const problems: Record<Problem, string> = {
    busy: copy.cameraBusy,
    denied: copy.cameraDenied,
    failed: copy.cameraFailed,
    missing: copy.cameraMissing,
  };

  return (
    <div
      aria-label={copy.cameraPanel}
      className="border-base-300 rounded-box space-y-3 border p-3"
      role="group"
    >
      {problem ? (
        <p className="alert alert-warning" role="alert">
          {problems[problem]}
        </p>
      ) : photo ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          alt={copy.photoPreview}
          className="rounded-box bg-base-300 max-h-80 w-full object-contain"
          src={photo.url}
        />
      ) : (
        <>
          <video
            aria-label={copy.cameraPreview}
            autoPlay
            className="rounded-box bg-base-300 max-h-80 w-full"
            muted
            onLoadedData={() => setReady(true)}
            playsInline
            ref={videoRef}
          />
          {ready ? null : <p role="status">{copy.cameraStarting}</p>}
        </>
      )}
      <div className="flex flex-wrap gap-2">
        {problem ? (
          <button className="btn btn-sm" onClick={restart} type="button">
            {copy.retry}
          </button>
        ) : photo ? (
          <>
            <button
              autoFocus
              className="btn btn-sm btn-primary"
              disabled={busy}
              onClick={() => onAttach(photo.blob)}
              type="button"
            >
              {copy.attachPhoto}
            </button>
            <button
              className="btn btn-sm"
              disabled={busy}
              onClick={restart}
              type="button"
            >
              {copy.retake}
            </button>
          </>
        ) : ready ? (
          <button
            autoFocus
            className="btn btn-sm btn-primary"
            onClick={capture}
            type="button"
          >
            {copy.takePhoto}
          </button>
        ) : null}
        <button
          className="btn btn-sm btn-ghost"
          disabled={busy}
          onClick={onCancel}
          type="button"
        >
          {copy.closeCamera}
        </button>
      </div>
    </div>
  );
}
