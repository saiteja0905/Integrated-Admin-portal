import React, { useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { Camera, Upload, Loader2, RotateCcw, Check, X, UserCircle } from 'lucide-react';
import { API, assetUrl, getErrorMessage } from '../lib/api';

const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
const ALLOWED_TYPES = ['image/jpeg', 'image/png'];

export const uploadImage = async (file) => {
  const formData = new FormData();
  formData.append('file', file);
  const response = await axios.post(`${API}/upload`, formData);
  return response.data.url;
};

export const checkImageFile = (file) => {
  if (!ALLOWED_TYPES.includes(file.type) && !/\.(jpe?g|png)$/i.test(file.name)) {
    return 'Please choose a JPG, JPEG or PNG image.';
  }
  if (file.size > MAX_PHOTO_BYTES) return 'This image is larger than 10 MB. Please choose a smaller one.';
  return null;
};

const cameraSupported = () => typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;

// Profile photo: take a live photo with the camera, or upload an existing image.
export const ProfilePhotoPicker = ({ value, onChange, error }) => {
  const [mode, setMode] = useState('idle'); // idle | camera | captured
  const [captured, setCaptured] = useState(null); // { blob, dataUrl }
  const [uploading, setUploading] = useState(false);
  const [message, setMessage] = useState(null);
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const fileInputRef = useRef(null);

  const stopCamera = () => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
  };

  useEffect(() => stopCamera, []);

  useEffect(() => {
    if (mode === 'camera' && videoRef.current && streamRef.current) {
      videoRef.current.srcObject = streamRef.current;
    }
  }, [mode]);

  const save = async (file) => {
    setUploading(true);
    setMessage(null);
    try {
      onChange(await uploadImage(file));
      setMode('idle');
      setCaptured(null);
    } catch (err) {
      setMessage(getErrorMessage(err, 'Could not upload the photo. Please try again.'));
    } finally {
      setUploading(false);
    }
  };

  const openCamera = async () => {
    setMessage(null);
    if (!cameraSupported()) {
      setMessage('Camera is not available on this device or browser. Please use Upload Photo instead.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 640 }, height: { ideal: 640 }, facingMode: 'user' }
      });
      streamRef.current = stream;
      setMode('camera');
    } catch {
      setMessage('Camera access was blocked or is unavailable. You can allow camera access in your browser settings, or use Upload Photo instead.');
    }
  };

  const capture = () => {
    const video = videoRef.current;
    if (!video) return;
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth || 640;
    canvas.height = video.videoHeight || 640;
    canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.9);
    canvas.toBlob((blob) => {
      if (!blob) return;
      stopCamera();
      setCaptured({ blob, dataUrl });
      setMode('captured');
    }, 'image/jpeg', 0.9);
  };

  const cancelCamera = () => {
    stopCamera();
    setCaptured(null);
    setMode('idle');
  };

  const handleFile = (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const problem = checkImageFile(file);
    if (problem) {
      setMessage(problem);
      return;
    }
    save(file);
  };

  return (
    <div>
      <div className="flex flex-col sm:flex-row sm:items-center gap-4">
        <div className="w-24 h-24 rounded-full overflow-hidden border-2 border-orange-200 bg-gray-100 flex items-center justify-center flex-shrink-0">
          {mode === 'captured' && captured ? (
            <img src={captured.dataUrl} alt="Captured preview" className="w-full h-full object-cover" />
          ) : value ? (
            <img src={assetUrl(value)} alt="Profile" className="w-full h-full object-cover" data-testid="profile-photo-preview" />
          ) : (
            <UserCircle className="w-14 h-14 text-gray-300" />
          )}
        </div>

        {mode === 'idle' && (
          <div className="flex flex-col sm:flex-row gap-2">
            <button
              type="button"
              onClick={openCamera}
              disabled={uploading}
              className="inline-flex items-center justify-center px-4 py-2 bg-orange-600 text-white rounded-lg hover:bg-orange-700 disabled:opacity-50"
            >
              <Camera className="w-4 h-4 mr-2" />
              {value ? 'Retake Live Photo' : 'Take Live Photo'}
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={uploading}
              className="inline-flex items-center justify-center px-4 py-2 border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50 disabled:opacity-50"
            >
              {uploading ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Upload className="w-4 h-4 mr-2" />}
              {value ? 'Replace Photo' : 'Upload Photo'}
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/jpeg,image/png,.jpg,.jpeg,.png"
              className="hidden"
              onChange={handleFile}
              data-testid="profile-photo-input"
            />
          </div>
        )}

        {mode === 'captured' && (
          <div className="flex flex-col sm:flex-row gap-2">
            <button
              type="button"
              onClick={() => save(new File([captured.blob], 'profile_photo.jpg', { type: 'image/jpeg' }))}
              disabled={uploading}
              className="inline-flex items-center justify-center px-4 py-2 bg-orange-600 text-white rounded-lg hover:bg-orange-700 disabled:opacity-50"
            >
              {uploading ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Check className="w-4 h-4 mr-2" />}
              Use This Photo
            </button>
            <button
              type="button"
              onClick={openCamera}
              disabled={uploading}
              className="inline-flex items-center justify-center px-4 py-2 border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50 disabled:opacity-50"
            >
              <RotateCcw className="w-4 h-4 mr-2" />
              Retake
            </button>
            <button
              type="button"
              onClick={cancelCamera}
              disabled={uploading}
              className="inline-flex items-center justify-center px-4 py-2 text-gray-600 rounded-lg hover:bg-gray-100"
            >
              Cancel
            </button>
          </div>
        )}
      </div>

      {mode === 'camera' && (
        <div className="mt-4 rounded-lg border border-gray-200 p-4 bg-gray-50">
          <video ref={videoRef} autoPlay playsInline muted className="w-full max-w-sm mx-auto rounded-lg bg-black" data-testid="camera-preview" />
          <div className="flex justify-center gap-2 mt-3">
            <button
              type="button"
              onClick={capture}
              className="inline-flex items-center px-4 py-2 bg-orange-600 text-white rounded-lg hover:bg-orange-700"
            >
              <Camera className="w-4 h-4 mr-2" />
              Capture
            </button>
            <button
              type="button"
              onClick={cancelCamera}
              className="inline-flex items-center px-4 py-2 border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50"
            >
              <X className="w-4 h-4 mr-2" />
              Cancel
            </button>
          </div>
        </div>
      )}

      <p className="text-sm text-gray-500 mt-2">JPG, JPEG or PNG, up to 10 MB.</p>
      {(message || error) && <p className="text-sm text-red-600 mt-1" role="alert">{message || error}</p>}
    </div>
  );
};
