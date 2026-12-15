import { useId } from 'react';
import { isNeuCollege, NEU_COLLEGES } from '../../shared/neu-colleges.ts';
import { Select } from './SelectionControls.tsx';

export function CollegeSelect({
  value,
  onChange,
  disabled,
  label = '学院',
  'data-track': trackId,
  'data-motion-value': motion
}: {
  value: string;
  onChange: (college: string) => void;
  disabled?: boolean;
  label?: string;
  'data-track': string;
  'data-motion-value'?: string;
}) {
  const hintId = useId();
  const selected = isNeuCollege(value) ? value : '';
  const legacy = !!value && !selected;
  return (
    <>
      <Select
        data-track={trackId}
        data-motion-value={motion}
        aria-label={label}
        aria-describedby={legacy ? hintId : undefined}
        value={selected}
        placeholder="请选择学院"
        required
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      >
        {NEU_COLLEGES.map((college) => (
          <option key={college} value={college}>
            {college}
          </option>
        ))}
      </Select>
      {legacy && (
        <small id={hintId} className="college-history">
          原学院为“{value}”，请从名单中重新选择。
        </small>
      )}
    </>
  );
}
