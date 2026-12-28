const key=mode=>'scorezero_preferences_'+mode;

export function readPreferences(mode){
  try{
    const value=JSON.parse(localStorage.getItem(key(mode))||'null');
    if(value&&typeof value==='object'&&!Array.isArray(value)) return value;
  }catch{}
  return {};
}

export function rememberPreferences(mode,fields){
  try{
    localStorage.setItem(key(mode),JSON.stringify({...readPreferences(mode),...fields}));
  }catch{}
}
