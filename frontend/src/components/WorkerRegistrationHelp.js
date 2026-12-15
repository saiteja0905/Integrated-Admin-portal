// Worker Registration Help: a top-right button on the worker auth page that opens the
// registration video and the English / Telugu / Hindi registration guides.
// Everything stays inside a popup, so the login and registration forms keep their state.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  BookOpen,
  ChevronRight,
  Download,
  ExternalLink,
  FileText,
  HelpCircle,
  PlayCircle,
  X
} from 'lucide-react';

const HELP_FILES = `${process.env.PUBLIC_URL || ''}/worker-registration-help`;
const VIDEO_URL = `${HELP_FILES}/Sanyuth_Worker_Registration_Tutorial.mp4`;

const GUIDES = [
  { code: 'en', label: 'English', title: 'Worker Registration Guide – English', file: 'Sanyuth_Worker_Registration_Guide_English.pdf' },
  { code: 'te', label: 'తెలుగు (Telugu)', title: 'Worker Registration Guide – తెలుగు', file: 'Sanyuth_Worker_Registration_Guide_Telugu.pdf' },
  { code: 'hi', label: 'हिन्दी (Hindi)', title: 'Worker Registration Guide – हिन्दी', file: 'Sanyuth_Worker_Registration_Guide_Hindi.pdf' }
];

// Browsers without a built-in PDF viewer (e.g. Chrome on Android) get open/download buttons
const canShowPdfInline = () =>
  typeof navigator === 'undefined' || navigator.pdfViewerEnabled !== false;

const PANEL_WIDTH = {
  menu: 'max-w-md',
  languages: 'max-w-md',
  video: 'max-w-3xl',
  document: 'max-w-5xl'
};

const OptionButton = ({ icon: Icon, label, hint, onClick, lang, testId }) => (
  <button
    type="button"
    onClick={onClick}
    data-testid={testId}
    className="w-full flex items-center gap-4 p-4 rounded-xl border-2 border-gray-200 hover:border-orange-300 hover:bg-orange-50 text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-500"
  >
    <span className="w-11 h-11 rounded-lg bg-orange-100 text-orange-600 flex items-center justify-center flex-shrink-0">
      <Icon className="w-6 h-6" />
    </span>
    <span className="flex-1 min-w-0">
      <span className="block font-semibold text-gray-900" lang={lang}>{label}</span>
      {hint && <span className="block text-sm text-gray-600 mt-0.5">{hint}</span>}
    </span>
    <ChevronRight className="w-5 h-5 text-gray-400 flex-shrink-0" />
  </button>
);

export const WorkerRegistrationHelp = () => {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState('menu'); // menu | video | languages | document
  const [guide, setGuide] = useState(null);
  const triggerRef = useRef(null);
  const dialogRef = useRef(null);

  const close = useCallback(() => {
    setOpen(false);
    setView('menu');
    setGuide(null);
    // Return focus to the help button; the page and its form are left exactly as they were
    setTimeout(() => triggerRef.current?.focus(), 0);
  }, []);

  const back = useCallback(() => {
    if (view === 'document') setView('languages');
    else setView('menu');
  }, [view]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') close();
    };
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = previousOverflow;
    };
  }, [open, close]);

  // Move focus into the popup whenever its screen changes
  useEffect(() => {
    if (open) dialogRef.current?.querySelector('button')?.focus();
  }, [open, view]);

  const openGuide = (selected) => {
    setGuide(selected);
    setView('document');
  };

  const guideUrl = guide ? `${HELP_FILES}/${guide.file}` : '';
  const title = {
    menu: 'Worker Registration Help',
    video: 'Worker Registration Video',
    languages: 'Choose Your Preferred Language',
    document: guide?.title
  }[view];

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        data-testid="worker-registration-help-button"
        className="absolute top-4 right-4 sm:top-6 sm:right-6 z-10 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white border border-orange-200 text-orange-700 text-xs sm:text-sm font-semibold shadow-sm hover:bg-orange-50 hover:border-orange-300 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-500"
      >
        <HelpCircle className="w-4 h-4" />
        Worker Registration Help
      </button>

      {open && (
        <div
          className="fixed inset-0 z-50 bg-black bg-opacity-50 flex items-center justify-center p-3 sm:p-4"
          onMouseDown={(e) => e.target === e.currentTarget && close()}
        >
          <div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="worker-help-title"
            data-testid="worker-registration-help-dialog"
            className={`bg-white rounded-2xl shadow-xl border border-orange-100 w-full ${PANEL_WIDTH[view]} flex flex-col ${
              view === 'document' ? 'h-[92vh]' : 'max-h-[92vh]'
            }`}
          >
            {/* Header: back, title, close */}
            <div className="flex items-center gap-2 px-4 sm:px-5 py-3 border-b border-gray-100 flex-shrink-0">
              {view !== 'menu' && (
                <button
                  type="button"
                  onClick={back}
                  aria-label="Back"
                  data-testid="worker-help-back"
                  className="p-1.5 -ml-1.5 rounded-lg text-gray-500 hover:text-gray-900 hover:bg-gray-100"
                >
                  <ArrowLeft className="w-5 h-5" />
                </button>
              )}
              <h2 id="worker-help-title" className="flex-1 min-w-0 break-words text-base sm:text-lg leading-snug font-bold text-gray-900">
                {title}
              </h2>
              {view === 'document' && guide && (
                <div className="flex items-center gap-1 sm:gap-2 flex-shrink-0">
                  <a
                    href={guideUrl}
                    download={guide.file}
                    data-testid="worker-guide-download"
                    className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-lg bg-orange-600 text-white text-sm font-semibold hover:bg-orange-700"
                  >
                    <Download className="w-4 h-4" />
                    <span className="hidden sm:inline">Download</span>
                  </a>
                  <a
                    href={guideUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label="Open in a new tab"
                    title="Open in a new tab"
                    className="p-1.5 rounded-lg text-gray-500 hover:text-gray-900 hover:bg-gray-100"
                  >
                    <ExternalLink className="w-5 h-5" />
                  </a>
                </div>
              )}
              <button
                type="button"
                onClick={close}
                aria-label="Close"
                data-testid="worker-help-close"
                className="p-1.5 -mr-1.5 rounded-lg text-gray-400 hover:text-gray-700 hover:bg-gray-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Body */}
            <div className={`flex-1 min-h-0 ${view === 'document' ? '' : 'overflow-y-auto p-4 sm:p-5'}`}>
              {view === 'menu' && (
                <div className="space-y-3">
                  <p className="text-sm text-gray-600 mb-4">
                    Learn how to register as a worker on Sanyuth. Choose your preferred learning method.
                  </p>
                  <OptionButton
                    icon={PlayCircle}
                    label="Watch Registration Video"
                    hint="A short video walkthrough of the registration steps"
                    onClick={() => setView('video')}
                    testId="worker-help-watch-video"
                  />
                  <OptionButton
                    icon={BookOpen}
                    label="Read Registration Guide"
                    hint="Step-by-step guide in English, Telugu or Hindi"
                    onClick={() => setView('languages')}
                    testId="worker-help-read-guide"
                  />
                </div>
              )}

              {view === 'video' && (
                <video
                  key={VIDEO_URL}
                  src={VIDEO_URL}
                  controls
                  playsInline
                  preload="metadata"
                  data-testid="worker-registration-video"
                  className="w-full max-h-[75vh] rounded-xl bg-black"
                >
                  Your browser cannot play this video.{' '}
                  <a href={VIDEO_URL} className="text-orange-600 underline">Download the registration video</a>.
                </video>
              )}

              {view === 'languages' && (
                <div className="space-y-3">
                  {GUIDES.map((g) => (
                    <OptionButton
                      key={g.code}
                      icon={FileText}
                      label={g.label}
                      lang={g.code}
                      onClick={() => openGuide(g)}
                      testId={`worker-guide-${g.code}`}
                    />
                  ))}
                </div>
              )}

              {view === 'document' && guide && (
                canShowPdfInline() ? (
                  <iframe
                    key={guide.file}
                    title={guide.title}
                    src={`${guideUrl}#view=FitH`}
                    data-testid="worker-guide-viewer"
                    className="w-full h-full rounded-b-2xl border-0 bg-gray-100"
                  />
                ) : (
                  <div className="h-full flex flex-col items-center justify-center text-center p-6" data-testid="worker-guide-fallback">
                    <FileText className="w-14 h-14 text-orange-500 mb-3" />
                    <p className="font-semibold text-gray-900" lang={guide.code}>{guide.title}</p>
                    <p className="text-sm text-gray-600 mt-1 mb-5 max-w-sm">
                      This browser cannot show the guide inside the page. Open it to read it in your device's PDF viewer, or download it.
                    </p>
                    <div className="flex flex-col sm:flex-row gap-3 w-full sm:w-auto">
                      <a
                        href={guideUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg bg-orange-600 text-white font-semibold hover:bg-orange-700"
                      >
                        <ExternalLink className="w-4 h-4" /> Open Guide
                      </a>
                      <a
                        href={guideUrl}
                        download={guide.file}
                        className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg border border-gray-300 text-gray-700 font-semibold hover:bg-gray-50"
                      >
                        <Download className="w-4 h-4" /> Download Guide
                      </a>
                    </div>
                  </div>
                )
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
};
