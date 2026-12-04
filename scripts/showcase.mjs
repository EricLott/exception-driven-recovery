// Populate the running console with real outcomes while leaving the first
// walkthrough operation available for a visitor. This drives only loopback.
import { setTimeout as delay } from 'node:timers/promises';
const port = Number(process.env.EDR_PORT ?? 4173);
const base = 'http://127.0.0.1:' + port;
async function request(route, body) {
  const response = await fetch(base + route, { redirect:'error',signal:AbortSignal.timeout(5000),
    ...(body ? {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)} : {}) });
  if (!response.ok) throw new Error('Local service returned HTTP ' + response.status);
  return response.json();
}
for (const scenarioId of ['high-risk','regression','rollback','boundary']) {
  const result=await request('/api/run',{scenarioId});
  if (result.ok) {console.log(scenarioId,'already healthy');continue;}
  let {incident}=await request('/api/incidents',{scenarioId,sha:result.sha,error:result.error});
  const timeout=Date.now()+180000;
  while(!incident.finishedAt && Date.now()<timeout) {
    await delay(200);
    ({incident}=await request('/api/incidents/'+incident.id));
  }
  console.log(scenarioId,incident.id,incident.state,incident.userState);
}
