'use strict';
// Source identities, never text similarity. Legacy id1|id2 bundles do not
// reveal each original shard, so they are deliberately not split or guessed. The optional chat guard prevents a
// malformed bundle from excluding records belonging to another conversation.
function expandSourceIds(message,chatId=''){
  const values=[message?.msgId,message?.sourceId,...(Array.isArray(message?.sourceIds)?message.sourceIds:[])];
  const out=new Set();
  for(const value of values){if(typeof value!=='string'||!value||value.length>1024||chatId&&!value.startsWith(chatId+':'))continue;out.add(value);}
  return [...out];
}
module.exports={expandSourceIds};
