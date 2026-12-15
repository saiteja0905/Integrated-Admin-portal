import React, { forwardRef } from 'react';
import { Lock, Eye, EyeOff } from 'lucide-react';

// Frontend-only check: the confirmation value is never sent to the server.
export const getConfirmPasswordError = (password, confirmPassword) => {
  if (!confirmPassword) return 'Please confirm your password.';
  if (confirmPassword !== password) return 'Passwords do not match.';
  return null;
};

// Matches the Password field on the customer and worker registration forms.
export const ConfirmPasswordField = forwardRef(
  ({ id, value, onChange, onBlur, error, showPassword, onToggleShow }, ref) => {
    const errorId = `${id}-error`;
    return (
      <div>
        <label htmlFor={id} className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1">
          Confirm Password
        </label>
        <div className="relative">
          <Lock className="w-4 h-4 text-gray-400 absolute left-3 top-3.5" />
          <input
            ref={ref}
            id={id}
            type={showPassword ? 'text' : 'password'}
            autoComplete="new-password"
            placeholder="Re-enter your password"
            className={`w-full pl-9 pr-10 py-2.5 border rounded-xl text-sm focus:outline-none focus:ring-2 ${
              error ? 'border-red-400 focus:ring-red-400' : 'border-gray-300 focus:ring-orange-500'
            }`}
            value={value}
            onChange={onChange}
            onBlur={onBlur}
            aria-invalid={error ? 'true' : 'false'}
            aria-describedby={error ? errorId : undefined}
          />
          <button
            type="button"
            onClick={onToggleShow}
            aria-label={showPassword ? 'Hide confirm password' : 'Show confirm password'}
            className="absolute right-3 top-3 text-gray-400 hover:text-gray-600"
          >
            {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
          </button>
        </div>
        {error && (
          <p id={errorId} role="alert" className="text-xs text-red-600 mt-1">
            {error}
          </p>
        )}
      </div>
    );
  }
);

ConfirmPasswordField.displayName = 'ConfirmPasswordField';
