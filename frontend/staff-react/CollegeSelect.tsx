import { useId } from 'react';
import { isNeuCollege, NEU_COLLEGES } from '../../shared/neu-colleges.ts';
import { Select } from './SelectionControls.tsx';

export function CollegeSelect({
  value,
  onChange,
  disabled,
  allowEmpty = false,
  label = '学院',
  'data-track': trackId,
  'data-motion-value': motion
}: {
  value: string;
  onChange: (college: string) => void;
  disabled?: boolean;
  allowEmpty?: boolean;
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
        required={!allowEmpty}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      >
        {allowEmpty && <option value="">留空</option>}
        {NEU_COLLEGES.map((college) => (
          <option key={college} value={college}>
            {college}
          </option>
        ))}
      </Select>
      {legacy && (
        <small id={hintId} className="college-history">
          原学院为“{value}”，{allowEmpty ? '请从名单中重新选择或留空。' : '请从名单中重新选择。'}
        </small>
      )}
    </>
  );
}
