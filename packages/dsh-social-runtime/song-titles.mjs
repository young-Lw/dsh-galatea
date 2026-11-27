// Compare a request with actual catalogue metadata. Separators within a title
// remain significant; never invent a singer by splitting arbitrary user text.
export const foldSongText=value=>value.normalize('NFKC').toLowerCase().replace(/\s+/gu,'');

export function matchesSongTitle(query,track){
  const q=foldSongText(query), title=foldSongText(track.title);
  if(q===title)return true;
  if(!track.artist)return false;
  const artist=foldSongText(track.artist);
  return ['·','•','-','—','–'].some(sep=>q===title+sep+artist||q===artist+sep+title);
}
