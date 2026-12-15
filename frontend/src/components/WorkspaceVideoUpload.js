import React, { useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { Video, Upload, RefreshCw, Trash2, CheckCircle2, AlertCircle, X } from 'lucide-react';
import { API, assetUrl, getErrorMessage } from '../lib/api';

export const MAX_VIDEO_BYTES = 20 * 1024 * 1024;
export const MAX_VIDEO_SECONDS = 60;
// Matches the backend tolerance: phone clips stopped at 1:00 often report 60.0x seconds.
const DURATION_TOLERANCE_SECONDS = 0.5;
const ALLOWED_EXTENSIONS = ['.mp4', '.mov', '.m4v'];
const METADATA_TIMEOUT_MS = 10000;

const formatBytes = (bytes) => `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
const formatDuration = (seconds) => {
  const total = Math.round(seconds);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
};

const readVideoDuration = (file) =>
  new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    const cleanup = () => {
      clearTimeout(timer);
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('timeout'));
    }, METADATA_TIMEOUT_MS);
    video.preload = 'metadata';
    video.muted = true;
    video.onloadedmetadata = () => {
      const { duration } = video;
      cleanup();
      if (Number.isFinite(duration) && duration > 0) resolve(duration);
      else reject(new Error('unknown duration'));
    };
    video.onerror = () => {
      cleanup();
      reject(new Error('unreadable'));
    };
    video.src = url;
  });

const validateVideoFile = async (file) => {
  const name = file.name.toLowerCase();
  if (!ALLOWED_EXTENSIONS.some((ext) => name.endsWith(ext))) {
    return 'Unsupported file type. Please choose an MP4 video.';
  }
  if (file.size === 0) {
    return 'This video file is empty. Please choose another video.';
  }
  if (file.size > MAX_VIDEO_BYTES) {
    return `This video is ${formatBytes(file.size)}. Maximum allowed size is 20 MB.`;
  }
  let duration;
  try {
    duration = await readVideoDuration(file);
  } catch {
    return "This video can't be played or may be corrupted. Please choose an MP4 video.";
  }
  if (duration > MAX_VIDEO_SECONDS + DURATION_TOLERANCE_SECONDS) {
    return `This video is ${Math.round(duration)} seconds long. Maximum allowed length is 60 seconds.`;
  }
  return null;
};

const deleteUploadedVideo = (video) => {
  if (!video?.filename) return;
  // Best effort: the server keeps any file that is still attached to a job.
  axios.delete(`${API}/upload/video/${video.filename}`).catch(() => {});
};

// value: { url, filename, name, size_bytes, duration_seconds } | null
export const WorkspaceVideoUpload = ({ value, onChange, onUploadingChange }) => {
  const [status, setStatus] = useState('idle'); // idle | validating | uploading
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState(null); // { message, retryable }
  const [pendingFile, setPendingFile] = useState(null);
  const fileInputRef = useRef(null);
  const abortRef = useRef(null);
  const busyRef = useRef(false);

  const busy = status !== 'idle';

  useEffect(() => {
    onUploadingChange?.(busy);
  }, [busy, onUploadingChange]);

  // Abort an in-flight upload if the customer leaves this step
  useEffect(
    () => () => {
      abortRef.current?.abort();
      onUploadingChange?.(false);
    },
    []
  );

  const openPicker = () => {
    if (busyRef.current) return;
    fileInputRef.current?.click();
  };

  const uploadFile = async (file) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setError(null);
    setPendingFile(file);
    setProgress(0);

    try {
      setStatus('validating');
      const validationError = await validateVideoFile(file);
      if (validationError) {
        setError({ message: validationError, retryable: false });
        return;
      }

      setStatus('uploading');
      const controller = new AbortController();
      abortRef.current = controller;
      const formData = new FormData();
      formData.append('file', file);
      const response = await axios.post(`${API}/upload/video`, formData, {
        signal: controller.signal,
        onUploadProgress: (event) => {
          if (event.total) setProgress(Math.round((event.loaded / event.total) * 100));
        },
      });

      const previous = value;
      onChange({ ...response.data, name: file.name });
      if (previous && previous.url !== response.data.url) deleteUploadedVideo(previous);
      setPendingFile(null);
    } catch (err) {
      if (axios.isCancel(err)) {
        setPendingFile(null);
        return;
      }
      const statusCode = err?.response?.status;
      setError({
        message: getErrorMessage(err, 'Video upload failed. Please try again.'),
        retryable: !statusCode || statusCode >= 500,
      });
    } finally {
      abortRef.current = null;
      busyRef.current = false;
      setStatus('idle');
    }
  };

  const handleFileSelected = (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) uploadFile(file);
  };

  const cancelUpload = () => abortRef.current?.abort();

  const removeVideo = () => {
    if (busyRef.current) return;
    deleteUploadedVideo(value);
    onChange(null);
    setError(null);
    setPendingFile(null);
  };

  const errorBox = error && (
    <div role="alert" className="mt-3 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
      <AlertCircle className="w-5 h-5 flex-shrink-0" />
      <div className="flex-1">
        <p>{error.message}</p>
        <div className="mt-2 flex flex-wrap gap-3">
          {error.retryable && pendingFile && (
            <button type="button" onClick={() => uploadFile(pendingFile)} className="font-medium text-red-700 underline hover:text-red-800">
              Retry upload
            </button>
          )}
          <button type="button" onClick={openPicker} className="font-medium text-red-700 underline hover:text-red-800">
            Choose another video
          </button>
        </div>
      </div>
    </div>
  );

  const progressRow = busy && (
    <div className="mt-4 text-left" aria-live="polite">
      <div className="flex items-center justify-between text-sm text-gray-600 mb-2">
        <span className="truncate mr-2">
          {status === 'validating' ? 'Checking video...' : `Uploading ${pendingFile?.name || 'video'}...`}
        </span>
        <span className="flex items-center gap-3 flex-shrink-0">
          {status === 'uploading' && <span>{progress}%</span>}
          {status === 'uploading' && (
            <button type="button" onClick={cancelUpload} className="flex items-center text-gray-500 hover:text-gray-700">
              <X className="w-4 h-4 mr-1" />
              Cancel
            </button>
          )}
        </span>
      </div>
      <div className="h-2 rounded-full bg-gray-200 overflow-hidden">
        <div
          className="h-2 rounded-full bg-orange-500 transition-all"
          style={{ width: `${status === 'validating' ? 5 : progress}%` }}
        />
      </div>
    </div>
  );

  return (
    <div>
      <label className="block text-sm font-medium text-gray-700 mb-2">
        Upload Workspace Video (Optional)
      </label>
      <input
        type="file"
        accept="video/mp4,video/quicktime,.mp4,.mov,.m4v"
        className="hidden"
        ref={fileInputRef}
        onChange={handleFileSelected}
        disabled={busy}
        data-testid="workspace-video-input"
      />

      {value ? (
        <div className="rounded-lg border border-gray-200 p-4">
          <div className="flex items-center text-sm font-medium text-green-700 mb-3">
            <CheckCircle2 className="w-5 h-5 mr-2 text-green-500" />
            Video uploaded successfully
          </div>
          <video
            key={value.url}
            src={assetUrl(value.url)}
            controls
            playsInline
            preload="metadata"
            className="w-full max-h-80 rounded-lg bg-black"
          />
          <p className="mt-2 text-sm text-gray-500 truncate">
            {[value.name, value.duration_seconds && formatDuration(value.duration_seconds), value.size_bytes && formatBytes(value.size_bytes)]
              .filter(Boolean)
              .join(' · ')}
          </p>
          {progressRow}
          <div className="mt-4 flex flex-col sm:flex-row gap-3">
            <button
              type="button"
              onClick={openPicker}
              disabled={busy}
              className="flex items-center justify-center px-4 py-2 border border-gray-300 text-gray-700 bg-white rounded-lg hover:bg-gray-50 disabled:opacity-50"
            >
              <RefreshCw className="w-4 h-4 mr-2" />
              Replace Video
            </button>
            <button
              type="button"
              onClick={removeVideo}
              disabled={busy}
              className="flex items-center justify-center px-4 py-2 border border-red-200 text-red-700 bg-white rounded-lg hover:bg-red-50 disabled:opacity-50"
            >
              <Trash2 className="w-4 h-4 mr-2" />
              Remove Video
            </button>
          </div>
          {errorBox}
        </div>
      ) : (
        <div
          className={`border-2 border-dashed rounded-lg p-6 text-center transition-colors ${
            busy ? 'border-orange-300 bg-orange-50' : 'border-gray-300 hover:border-orange-500'
          }`}
        >
          <Video className={`w-12 h-12 mx-auto mb-4 ${busy ? 'text-orange-500' : 'text-gray-400'}`} />
          <p className="text-gray-600 font-medium">
            Upload a short video of your workspace to help workers understand the job environment.
          </p>
          <p className="text-sm text-gray-500 mt-1">
            MP4 preferred · Maximum 60 seconds · Maximum 20 MB · Optional
          </p>
          {busy ? (
            progressRow
          ) : (
            <button
              type="button"
              onClick={openPicker}
              className="mt-4 inline-flex items-center px-6 py-3 bg-orange-600 text-white rounded-lg font-medium hover:bg-orange-700"
            >
              <Upload className="w-4 h-4 mr-2" />
              Choose Video
            </button>
          )}
          {errorBox && <div className="text-left">{errorBox}</div>}
        </div>
      )}
    </div>
  );
};
