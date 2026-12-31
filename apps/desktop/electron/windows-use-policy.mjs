// Shared desktop policy controls eligibility, never a local execution grant.
export function desktopScope(input){
  const parts=[input?.baseUrl,input?.organizationId??null,input?.userId];
  const local=input?.signedIn===false&&input?.localSession===true;
  const valid=v=>typeof v==='string'&&v.trim()===v&&v.length>0;
  const account=input?.signedIn===true&&valid(parts[0])&&valid(parts[2])&&
    (parts[1]===null||valid(parts[1]));
  const principal=local?'local':account?JSON.stringify(parts):null;
  return {principal,blocked:!principal||input?.config?.allowBuiltInExtensions===false,
    persistent:account&&valid(parts[1])};
}

export function windowsAccess({principal,blocked,ownerValid,desktopEnabled,env=process.env}){
  const disabled=(env.JW_CUA_DISABLED_ACTIONS??'').split(',').map(s=>s.trim().toLowerCase()).filter(Boolean);
  const enabled=!!principal&&ownerValid===true&&blocked===false&&
    env.JW_CUA_DISABLED!=='1'&&disabled.every(k=>['format','calc','zoom','input','select','screenshot'].includes(k));
  return {enabled,disabled,available:enabled&&(desktopEnabled??(env.JW_CUA_CHAT==='1')),legacy:enabled&&desktopEnabled!==false&&env.JW_CUA_LEGACY==='1'};
}

// Legacy grants can cover multiple operations. Deny the entire affected target
// rather than trusting a caller-supplied action label or plan description.
export function targetAllowed(policy,item,image=false){
  if(!policy.enabled)return false;
  const denied=policy.disabled;
  if(image&&denied.includes('screenshot'))return false;
  const app=item?.app??'';
  if(/^calculator(app)?$/i.test(app))return !denied.includes('calc');
  if(/^notepad$/i.test(app))return !['format','input','select'].some(k=>denied.includes(k));
  if(/^(ms)?paint$/i.test(app))return !['zoom','select'].some(k=>denied.includes(k));
  return !denied.some(k=>k!=='screenshot');
}
