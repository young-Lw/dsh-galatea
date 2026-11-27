// A saved runtime acknowledgement is not proof that the runtime is still online.
// This is an administrator read model only; it never starts any service.
export function withContinuityAvailability(view, services, now=Date.now()) {
 const dshReady=services?.dsh?.ready===true, qqReady=services?.napcat?.ready===true;
 const reportedApplied=view.applied===true;
 const applied=reportedApplied&&dshReady&&!view.reportedStoppedAt;
 const availability=!services?'unknown':!dshReady||view.reportedStoppedAt?'offline':!applied?'awaiting-settings':!qqReady?'qq-offline':'ready';
 return {...view,diagnostics:view.diagnostics?{...view.diagnostics,applied:applied&&view.diagnostics.applied}:undefined,reportedApplied,applied,availability,
  connection:{dshReady,qqReady,checkedAt:new Date(now).toISOString()},
  consoleRevision:'1.50.2-cross-part-summary'};
}
