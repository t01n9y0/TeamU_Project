export function calculateRoomScores(room){
  const byId=Object.fromEntries(room.rawPlayers.map(player=>{
    const startScore=(player.startGeneration||'')===(room.startGeneration||'')?Number(player.startScore||0):0;
    return [player.id,{...player,startScore,score:startScore}];
  }));
  room.records=room.allRecords.filter(record=>(record.scoreGeneration||'')===(room.scoreGeneration||''));
  for(const record of room.records){
    for(const {playerId,points} of record.items||[]){
      if(Object.hasOwn(byId,playerId)) byId[playerId].score+=Number(points||0);
    }
  }
  room.players=Object.values(byId).sort((a,b)=>(a.order||0)-(b.order||0));
}
