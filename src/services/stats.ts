import { campusId } from '../modules/authorization/scopes.ts';
import { statsStart } from '../../shared/statistics.ts';
import type { StaffAccountDto } from '../../shared/staff-types.ts';
import type { statsRepository } from '../db/stats.ts';
import type { appointmentRepository } from '../db/appointments.ts';
import type { StaffService } from './staff-platform.ts';
import { dateKey } from '../../shared/time.ts';
import { staffIdentities } from '../../shared/staff-identities.ts';
import { requireCampus, requireRole } from './permissions.ts';

export function statsService(
  stats: ReturnType<typeof statsRepository>,
  appointments: Pick<ReturnType<typeof appointmentRepository>, 'expirePending'>,
  clock = () => new Date(),
  staff: Pick<StaffService, 'scopedActor'> & Partial<Pick<StaffService, 'contextFor' | 'evaluate'>>
) {
  return {
    async summary(
      { range, day, campus = '' }: { range?: string; day?: string; campus?: string },
      actor: StaffAccountDto
    ) {
      requireRole(actor, 'technician');
      const context = await staff.contextFor?.(actor);
      actor = await staff.scopedActor(actor, 'statistics.read', context);
      if (campus) requireCampus(actor, campus);
      const availableCampuses = actor.authorizedCampuses;
      const campuses = campus ? [campus] : availableCampuses;
      const instant = clock();
      await appointments.expirePending(instant.toISOString(), { campuses });
      const today = dateKey(instant);
      const start = day || statsStart(range || '7', today);
      const end = day || (start ? today : '');
      const dutyCampuses = campuses.map((name) => campusId(name));
      const canReadDuty =
        context &&
        dutyCampuses.every(
          (id) => staff.evaluate?.(context, 'attendance.export', { campusId: id }).allowed
        );
      const result = await stats.aggregate({
        start,
        end,
        day,
        campuses,
        identityDate: today,
        instant: instant.toISOString(),
        dutyCampuses: canReadDuty ? dutyCampuses : []
      });
      const { total, completed, expired, classified, repaired } = result.summary;
      const technicians = result.technicians.map((row) => {
        const identities = staffIdentities({
          actor: { role: row.role ?? undefined },
          businessDate: today,
          memberships: JSON.parse(row.identity_memberships),
          specialIdentities: JSON.parse(row.special_identities || '[]')
        });
        return [
          row.account,
          {
            assignedToName: row.assigned_to_name || '',
            studentId: row.student_id || '',
            identity: identities[0] ?? null,
            started: row.started,
            completed: row.completed
          }
        ] as const;
      });
      const { repairMinutes, repairSamples, waitMinutes, waitSamples, ...summary } = result.summary;
      return {
        range,
        day,
        availableCampuses,
        ...summary,
        first: start,
        last: end,
        demand: result.demand,
        repairSamples,
        waitSamples,
        averageRepair: repairSamples ? Math.round(repairMinutes / repairSamples) : null,
        averageWait: waitSamples ? Math.round(waitMinutes / waitSamples) : null,
        duty: result.duty,
        sites: result.campuses,
        firstBacklog: result.firstBacklog,
        repairSuccessRate: classified ? Math.round((repaired / classified) * 100) : 0,
        completionRate: total ? Math.round((completed / total) * 100) : 0,
        expiredRate: total ? Math.round((expired / total) * 100) : 0,
        daily: Object.fromEntries(result.daily.map(({ date, ...counts }) => [date, counts])),
        faults: Object.fromEntries(result.faults.map((row) => [row.label || '未分类', row.total])),
        faultResults: Object.fromEntries(
          result.faults.map((row) => [
            row.label || '未分类',
            { partial: row.partial, unresolved: row.unresolved }
          ])
        ),
        campuses: Object.fromEntries(
          result.campuses.map((row) => [row.label || '未填写', row.total])
        ),
        technicians: Object.fromEntries(technicians)
      };
    }
  };
}
