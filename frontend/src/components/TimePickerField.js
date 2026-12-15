// Shared time field for the whole app: a field-styled button that opens the Sanyuth
// time dialog (type the hour and minutes, choose AM or PM, then Confirm or Cancel).
// Values stay exactly as before: "HH:MM" in 24-hour time, or "" when empty.
import React, { useRef, useState } from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { ChevronDown, ChevronUp, Clock, X } from 'lucide-react';
import { formatTime12 } from '../lib/workerProfile';

// "13:05" -> { hour: '1', minute: '05', period: 'PM' }; anything else -> null
export const parseTime24 = (value) => {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value || '');
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return {
    hour: String(((hours + 11) % 12) + 1),
    minute: String(minutes).padStart(2, '0'),
    period: hours >= 12 ? 'PM' : 'AM'
  };
};

// ('1', '5', 'PM') -> "13:05"
export const toTime24 = (hour, minute, period) => {
  const hours = (Number(hour) % 12) + (period === 'PM' ? 12 : 0);
  return `${String(hours).padStart(2, '0')}:${String(Number(minute)).padStart(2, '0')}`;
};

const validHour = (text) => /^\d{1,2}$/.test(text) && Number(text) >= 1 && Number(text) <= 12;
const validMinute = (text) => /^\d{1,2}$/.test(text) && Number(text) <= 59;
const HOUR_ERROR = 'Enter an hour from 1 to 12.';
const MINUTE_ERROR = 'Enter minutes from 00 to 59.';

const stepValue = (text, delta, min, max) => {
  const current = /^\d+$/.test(text) ? Number(text) : (delta > 0 ? min - 1 : max + 1);
  const span = max - min + 1;
  return String(((current - min + delta + span * 2) % span) + min);
};

const StepButton = ({ onClick, label, icon: Icon }) => (
  <button
    type="button"
    tabIndex={-1}
    onClick={onClick}
    aria-label={label}
    className="w-full h-8 flex items-center justify-center rounded-lg text-gray-400 hover:text-orange-600 hover:bg-orange-50 transition-colors"
  >
    <Icon className="w-5 h-5" />
  </button>
);

const TimeUnitInput = ({ id, label, value, placeholder, invalid, inputRef, onChange, onBlur, onStep, onKeyDown }) => (
  <div className="flex flex-col items-center w-16 sm:w-20">
    <label htmlFor={id} className="h-5 mb-1 text-xs font-semibold text-gray-500 uppercase tracking-wide">{label}</label>
    <StepButton onClick={() => onStep(1)} label={`Increase ${label.toLowerCase()}`} icon={ChevronUp} />
    <input
      ref={inputRef}
      id={id}
      type="text"
      inputMode="numeric"
      autoComplete="off"
      maxLength={2}
      value={value}
      placeholder={placeholder}
      aria-invalid={invalid}
      onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, 2))}
      onBlur={onBlur}
      onFocus={(e) => e.target.select()}
      onKeyDown={(e) => {
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault();
          onStep(e.key === 'ArrowUp' ? 1 : -1);
        } else {
          onKeyDown(e);
        }
      }}
      className={`w-full h-16 text-center text-3xl font-bold text-gray-900 placeholder:text-gray-300 placeholder:font-semibold border rounded-xl focus:outline-none focus:ring-2 focus:ring-orange-500 focus:border-transparent ${
        invalid ? 'border-red-400' : 'border-gray-300'
      }`}
    />
    <StepButton onClick={() => onStep(-1)} label={`Decrease ${label.toLowerCase()}`} icon={ChevronDown} />
  </div>
);

// The dialog body. It mounts each time the dialog opens, so it always starts from the field's current value.
const TimeDialogBody = ({ fieldId, value, onConfirm }) => {
  const initial = parseTime24(value);
  const [hour, setHour] = useState(initial?.hour || '');
  const [minute, setMinute] = useState(initial?.minute || '');
  const [period, setPeriod] = useState(initial?.period || 'AM');
  const [errors, setErrors] = useState({});
  const minuteRef = useRef(null);

  const hourId = `${fieldId}-dialog-hour`;
  const minuteId = `${fieldId}-dialog-minute`;
  const errorText = errors.hour || errors.minute;
  const preview = validHour(hour) && validMinute(minute) ? formatTime12(toTime24(hour, minute, period)) : '';

  const changeHour = (text) => {
    setHour(text);
    setErrors((prev) => ({ ...prev, hour: null }));
    // Move on to the minutes once a valid hour can only be complete (e.g. "3" or "11");
    // an invalid hour such as "13" stays put so its error is shown here
    if (validHour(text) && (text.length === 2 || Number(text) >= 2)) {
      minuteRef.current?.focus();
    }
  };

  const changeMinute = (text) => {
    setMinute(text);
    setErrors((prev) => ({ ...prev, minute: null }));
  };

  // Steps use the latest value, so quick repeated presses all count
  const stepHour = (delta) => {
    setHour((prev) => stepValue(prev, delta, 1, 12));
    setErrors((prev) => ({ ...prev, hour: null }));
  };

  const stepMinute = (delta) => {
    setMinute((prev) => stepValue(prev, delta, 0, 59).padStart(2, '0'));
    setErrors((prev) => ({ ...prev, minute: null }));
  };

  // Typing "a" or "p" in either box picks AM or PM
  const periodKeys = (e) => {
    const key = e.key.toLowerCase();
    if (key === 'a' || key === 'p') {
      e.preventDefault();
      setPeriod(key === 'a' ? 'AM' : 'PM');
    }
  };

  const confirm = (e) => {
    e.preventDefault();
    // The dialog is portalled, so stop the submit reaching a form that contains the field
    e.stopPropagation();
    const next = {
      hour: validHour(hour) ? null : HOUR_ERROR,
      minute: validMinute(minute) ? null : MINUTE_ERROR
    };
    setErrors(next);
    if (next.hour || next.minute) return;
    onConfirm(toTime24(hour, minute, period));
  };

  return (
    <form onSubmit={confirm} noValidate>
      <div className="p-6">
        <div className="flex items-start justify-center gap-2 sm:gap-3">
          <TimeUnitInput
            id={hourId}
            label="Hour"
            value={hour}
            placeholder="hh"
            invalid={!!errors.hour}
            onChange={changeHour}
            onBlur={(e) => e.target.value && !validHour(e.target.value) && setErrors((prev) => ({ ...prev, hour: HOUR_ERROR }))}
            onStep={stepHour}
            onKeyDown={periodKeys}
          />
          <span className="mt-[3.25rem] h-16 flex items-center text-3xl font-bold text-gray-400" aria-hidden="true">:</span>
          <TimeUnitInput
            id={minuteId}
            label="Minutes"
            value={minute}
            placeholder="mm"
            invalid={!!errors.minute}
            inputRef={minuteRef}
            onChange={changeMinute}
            onBlur={(e) => {
              const text = e.target.value;
              if (!text) return;
              if (validMinute(text)) setMinute(text.padStart(2, '0'));
              else setErrors((prev) => ({ ...prev, minute: MINUTE_ERROR }));
            }}
            onStep={stepMinute}
            onKeyDown={periodKeys}
          />
          <div className="flex flex-col items-center w-16 sm:w-20">
            <span className="h-5 mb-1 text-xs font-semibold text-gray-500 uppercase tracking-wide" aria-hidden="true">&nbsp;</span>
            <div className="h-8" />
            <div className="w-full h-16 flex flex-col gap-1" role="group" aria-label="AM or PM">
              {['AM', 'PM'].map((option) => (
                <button
                  key={option}
                  type="button"
                  aria-pressed={period === option}
                  onClick={() => setPeriod(option)}
                  data-testid={`time-dialog-${option.toLowerCase()}`}
                  className={`flex-1 rounded-lg border-2 text-sm font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-500 ${
                    period === option
                      ? 'border-orange-500 bg-orange-50 text-orange-700'
                      : 'border-gray-200 text-gray-600 hover:border-orange-300'
                  }`}
                >
                  {option}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="mt-3 min-h-[1.25rem] text-center text-sm" aria-live="polite">
          {errorText ? (
            <p className="text-red-600" role="alert" data-testid="time-dialog-error">{errorText}</p>
          ) : preview ? (
            <p className="text-gray-600" data-testid="time-dialog-preview">Selected time: <span className="font-semibold text-gray-900">{preview}</span></p>
          ) : null}
        </div>
      </div>

      <div className="p-6 bg-gray-50 flex gap-3">
        <DialogPrimitive.Close
          type="button"
          className="flex-1 px-4 py-3 border border-gray-200 text-gray-700 rounded-xl hover:bg-white transition-colors"
        >
          Cancel
        </DialogPrimitive.Close>
        <button
          type="submit"
          data-testid="time-dialog-confirm"
          className="flex-1 px-4 py-3 bg-orange-600 text-white rounded-xl hover:bg-orange-700 transition-colors font-medium"
        >
          Confirm
        </button>
      </div>
    </form>
  );
};

/**
 * Time field used everywhere the app asks for a time.
 * value / onChange use "HH:MM" (24-hour) or "", exactly like <input type="time">.
 * className is the field's existing input style, so each form keeps its look.
 */
export const TimePickerField = ({
  id,
  label,
  value,
  onChange,
  className = '',
  iconClassName = 'w-5 h-5',
  placeholder = 'Select time',
  clearable = false,
  disabled = false
}) => {
  const [open, setOpen] = useState(false);
  const display = parseTime24(value) ? formatTime12(value) : '';

  return (
    <DialogPrimitive.Root open={open} onOpenChange={setOpen}>
      <div className="relative">
        <DialogPrimitive.Trigger asChild>
          <button
            id={id}
            type="button"
            disabled={disabled}
            aria-label={`${label}: ${display || 'not set'}. Choose a time`}
            data-testid="time-field"
            data-value={value || ''}
            className={`${className} flex items-center justify-between gap-2 text-left bg-white cursor-pointer disabled:cursor-not-allowed disabled:opacity-60`}
          >
            <span className={`truncate ${display ? 'text-gray-900' : 'text-gray-400'}`}>{display || placeholder}</span>
            <Clock className={`${iconClassName} text-gray-400 flex-shrink-0`} aria-hidden="true" />
          </button>
        </DialogPrimitive.Trigger>
        {clearable && display && !disabled && (
          <button
            type="button"
            onClick={() => onChange('')}
            aria-label={`Clear ${label}`}
            data-testid="time-field-clear"
            className="absolute right-10 top-1/2 -translate-y-1/2 p-1 rounded-md text-gray-400 hover:text-gray-700 hover:bg-gray-100"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-[60] bg-black/50" />
        <DialogPrimitive.Content
          data-testid="time-dialog"
          className="fixed left-1/2 top-1/2 z-[60] -translate-x-1/2 -translate-y-1/2 w-[calc(100%-2rem)] max-w-sm max-h-[calc(100vh-2rem)] overflow-y-auto bg-white rounded-2xl shadow-xl focus:outline-none"
          onOpenAutoFocus={(e) => {
            // Start typing straight away in the hour box
            e.preventDefault();
            document.getElementById(`${id}-dialog-hour`)?.focus();
          }}
        >
          <div className="p-6 border-b border-gray-100 flex justify-between items-start gap-3">
            <div className="flex items-start gap-3 min-w-0">
              <span className="w-10 h-10 rounded-full bg-orange-100 flex items-center justify-center flex-shrink-0">
                <Clock className="w-5 h-5 text-orange-600" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <DialogPrimitive.Title className="text-xl font-bold text-gray-900 break-words">{label}</DialogPrimitive.Title>
                <DialogPrimitive.Description className="text-sm text-gray-600 mt-0.5">
                  Type the hour and minutes, then choose AM or PM.
                </DialogPrimitive.Description>
              </div>
            </div>
            <DialogPrimitive.Close
              aria-label="Close"
              className="p-1 rounded-md text-gray-400 hover:text-gray-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-500"
            >
              <X className="w-5 h-5" />
            </DialogPrimitive.Close>
          </div>
          <TimeDialogBody
            fieldId={id}
            value={value}
            onConfirm={(next) => {
              onChange(next);
              setOpen(false);
            }}
          />
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
};
