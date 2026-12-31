// SPDX-License-Identifier: AGPL-3.0-only
import {phoneQuestion} from './bunny-phone.mjs';

// A destination is a request for Android policy review, never a capability.
export const switchTool={
  name:'switch_app',
  description:'Open an ordinary Android application by exact package name. To return, use the previous package. Wait for fresh observation after each switch.',
  parameters:{type:'object',properties:{target:{type:'string',maxLength:120}},required:['target'],additionalProperties:false}
};
export function destination(app,target){
  return target!==app && !!phoneQuestion({app:target,mode:'observe',steps:[]});
}
export function arrived(from,target,to){
  return destination(from.app,target)&&to?.app===target&&to.foreground===target&&
    typeof to.targetId==='string'&&/^[\w.:-]{1,160}$/.test(to.targetId)&&to.targetId!==from.targetId&&
    typeof to.pageId==='string'&&/^[\w.:-]{1,160}$/.test(to.pageId);
}
