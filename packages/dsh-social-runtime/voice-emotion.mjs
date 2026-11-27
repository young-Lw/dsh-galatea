export function speechStyle({text='',cue='',valence=0,emotion,urgent=false,style}={}){
  if(urgent)return'neutral';
  if(['warm','neutral','happy','shy','soft','teasing'].includes(style))return style;
  if(cue==='flustered')return'shy';
  if(emotion?.enabled&&emotion.energy<.4)return'soft';
  if(valence<-.15)return'soft';
  return'warm';
}
