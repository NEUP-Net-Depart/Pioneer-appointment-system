import type { Appointment } from './field/types.ts';
import { useEffect, useRef, useState } from 'react';
import { createSignaturePreview } from '../../shared/signature-pad.ts';
import { formatInstant } from '../../shared/time.ts';
import { Modal } from './field/ui';
import { useRepairTools } from './RepairTools';

export function RepairOriginal({ original }: { original: Appointment['original'] }) {
  const tools = useRepairTools();
  const [open, setOpen] = useState(false),
    [invalid, setInvalid] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (!open || !original?.signature || !canvas.current) return;
    try {
      const preview = createSignaturePreview(canvas.current, JSON.parse(original.signature));
      setInvalid(false);
      return () => preview.dispose();
    } catch {
      setInvalid(true);
    }
  }, [open, original?.signature]);
  if (!original) return null;
  return (
    <>
      <button
        data-track="staff.repairoriginal.button.1"
        type="button"
        className="repair-tool-trigger"
        onClick={() => (tools ? tools.request(null, () => setOpen(true)) : setOpen(true))}
      >
        查看原始登记与协议
      </button>
      {open && (
        <Modal title="原始登记与协议" onClose={() => setOpen(false)}>
          <dl className="repair-original">
            {[
              ['姓名', original.name],
              ['学号', original.studentId],
              ['设备类型', original.deviceType],
              ['原填厂商', original.brand],
              ['原填产品系列', original.series],
              ['原填型号', original.deviceModel],
              ['故障分类', original.faultType],
              ['原始故障', original.issue],
              ['原填保修', original.warranty],
              ['原填液金', original.liquidMetal],
              ['Dell G15/G16', original.dellG15],
              ['学院', original.college],
              ['设备序列号', original.serial],
              ['进水情况', original.liquidDrop],
              ['登记备注', original.note]
            ]
              .filter(([, value]) => value)
              .map(([label, value]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd data-motion-value="text">{value}</dd>
                </div>
              ))}
            <div>
              <dt>协议确认</dt>
              <dd data-motion-value="text">
                {original.agreementAt ? formatInstant(original.agreementAt) : '未记录'}{' '}
                {original.agreementVersion}
              </dd>
            </div>
          </dl>
          {original.signature && (
            <>
              <p className="field-muted">客户本人签名</p>
              <canvas
                className="repair-signature"
                ref={canvas}
                width="560"
                height="200"
                aria-label="客户本人签名"
              />
              {invalid && <p className="field-muted">历史签名格式无法展示。</p>}
            </>
          )}
        </Modal>
      )}
    </>
  );
}
