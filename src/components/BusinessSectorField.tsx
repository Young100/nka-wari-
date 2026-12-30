import React from 'react';
import {
  BUSINESS_SECTORS,
  CUSTOM_BUSINESS_SECTOR,
} from '../schemas/spaces.schema.ts';

interface BusinessSectorFieldProps {
  id: string;
  label: string;
  value: string;
  customValue: string;
  onValueChange: (value: string) => void;
  onCustomValueChange: (value: string) => void;
  onClearError: () => void;
  error?: string;
  disabled?: boolean;
  selectClassName: string;
  labelClassName: string;
  errorClassName: string;
}

export const BusinessSectorField: React.FC<BusinessSectorFieldProps> = ({
  id,
  label,
  value,
  customValue,
  onValueChange,
  onCustomValueChange,
  onClearError,
  error,
  disabled = false,
  selectClassName,
  labelClassName,
  errorClassName,
}) => {
  const isCustom = value === CUSTOM_BUSINESS_SECTOR;

  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className={labelClassName}>
        {label}
      </label>
      <select
        id={id}
        name="sector"
        required
        value={value}
        onChange={(event) => {
          onValueChange(event.target.value);
          onClearError();
        }}
        disabled={disabled}
        aria-invalid={Boolean(error)}
        className={selectClassName}
      >
        {BUSINESS_SECTORS.map((sector) => (
          <option key={sector} value={sector}>
            {sector}
          </option>
        ))}
      </select>

      {isCustom && (
        <div className="space-y-1.5">
          <label
            htmlFor={`${id}-custom`}
            className={labelClassName}
          >
            Précisez votre secteur
          </label>
          <input
            id={`${id}-custom`}
            name="customSector"
            type="text"
            required
            maxLength={120}
            value={customValue}
            onChange={(event) => {
              onCustomValueChange(event.target.value);
              onClearError();
            }}
            disabled={disabled}
            placeholder="Saisissez votre secteur d’activité"
            aria-invalid={Boolean(error)}
            className={selectClassName}
          />
        </div>
      )}

      {error && <p role="alert" className={errorClassName}>{error}</p>}
    </div>
  );
};
