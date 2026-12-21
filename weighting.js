// Mesh skin-weight computation. UI and export controls stay in rigging.js.
export function createWeightingTools({THREE,BONE_DEFS,modelLocalBounds,makeSurfaceDiffusionGraph,classifyArmSurfaceComponents,coincidentVertexGroups,getProtectedVertices,setStatus}){
function sideSignForName(sideName,centerX){
  const joint=BONE_DEFS.find(bone=>bone.name===`${sideName}Shoulder`&&bone.position)
    ||BONE_DEFS.find(bone=>bone.name===`${sideName}UpperArm`&&bone.position);
  const delta=joint?.position?.x-centerX;
  return Number.isFinite(delta)&&Math.abs(delta)>1e-7?Math.sign(delta):(sideName==='Left'?1:-1);
}
function sideNameForX(x,centerX){
  const sign=Math.sign(x-centerX);
  if(!sign)return null;
  return sign===sideSignForName('Left',centerX)?'Left':'Right';
}
function normalizeWeights(values,offset,boneCount){
  let sum=0;for(let b=0;b<boneCount;b++)sum+=values[offset+b];
  if(sum<=1e-12){values[offset]=1;sum=1;}
  for(let b=0;b<boneCount;b++)values[offset+b]/=sum;
}

function normalizeAllowedWeights(values,offset,boneOffset,boneCount,allowed,fallbackBone){
  let sum=0;
  for(let b=0;b<boneCount;b++){
    if(allowed[boneOffset+b])sum+=values[offset+b];
    else values[offset+b]=0;
  }
  if(sum<=1e-12){values[offset+fallbackBone]=1;return;}
  for(let b=0;b<boneCount;b++)if(allowed[boneOffset+b])values[offset+b]/=sum;
}

async function extendArmWeightsOverSurface(dense,allowedInfluences,graph,armSurfaceComponents,groups,segments,rootVertices,rootSize,count,boneCount){
  const armBones=new Set();
  for(const segment of segments)if(segment.isArmLimb){
    for(const boneIndex of [segment.a,segment.b])if(!/^(Left|Right)Shoulder$/.test(BONE_DEFS[boneIndex]?.name||''))armBones.add(boneIndex);
  }
  if(!armBones.size)return;
  const bounds=modelLocalBounds(),center=bounds.getCenter(new THREE.Vector3()),extent=bounds.getSize(new THREE.Vector3());
  const headSegment=segments.find(segment=>segment.name==='head');
  const headGuardRadius=Math.max(rootSize*0.09,headSegment?Math.sqrt(headSegment.lengthSq)*0.65:0);
  const hipY=BONE_DEFS.find(bone=>bone.name==='hip')?.position?.y??bounds.min.y+extent.y*0.46;
  const armCorridors=new Map();
  for(const sideName of ['Left','Right']){
    const side=sideSignForName(sideName,center.x);
    // Use only child arm-chain segments here. The shoulder segment starts at
    // the chest bone, so treating it as an arm segment injects torso weights
    // into the sleeve root and leaves the inner hem attached to the body.
    const sideSegments=segments.filter(segment=>segment.isArmLimb&&segment.name.startsWith(sideName));
    if(!sideSegments.length)continue;
    const armMinY=Math.min(...sideSegments.flatMap(segment=>[segment.ay,segment.by]));
    const armMaxY=Math.max(...sideSegments.flatMap(segment=>[segment.ay,segment.by]));
    const verticalPaddingDown=Math.max(rootSize*0.12,extent.y*0.055);
    const verticalPaddingUp=Math.max(rootSize*0.07,extent.y*0.035);
    const lateralLimit=Math.max(rootSize*0.045,extent.x*0.09);
    const seedRadius=Math.max(rootSize*0.17,extent.y*0.095);
      const shoulderSeedRadius=Math.max(rootSize*0.16,extent.y*0.09);
    const corridorRadius=Math.max(rootSize*0.22,extent.y*0.12);
    const mask=new Uint8Array(count);
    for(let vertex=0;vertex<count;vertex++){
      if(vertex>0&&vertex%16384===0){setStatus(`袖の近傍頂点を調べています… ${sideName}`);await new Promise(resolve=>requestAnimationFrame(resolve));}
      const x=rootVertices[vertex*3],y=rootVertices[vertex*3+1],z=rootVertices[vertex*3+2];
      const component=graph?.componentIds?.[vertex];
      const isSleeveComponent=component!=null&&component>=0&&armSurfaceComponents?.[component]===1;
      const lowerBodyVertex=y<hipY+extent.y*0.04;
      const outsideTorsoSide=(x-center.x)*side>=lateralLimit;
      const hangingSleeveBand=outsideTorsoSide&&y<armMinY-extent.y*0.025&&y>=hipY-extent.y*0.17;
      const allowedDown=isSleeveComponent||hangingSleeveBand?Math.max(rootSize*0.62,extent.y*0.38):verticalPaddingDown;
      const allowedRadius=isSleeveComponent||hangingSleeveBand?Math.max(rootSize*0.64,extent.y*0.38):corridorRadius;
      // Kimono-like sleeves can hang well below the elbow when the arm is
      // raised. Extend the corridor downward more than upward so the hanging
      // hem follows the connected sleeve without reaching hats or hair.
      if(y<armMinY-allowedDown||y>armMaxY+verticalPaddingUp)continue;
      if(headSegment){
        const dx=x-headSegment.ax,dy=y-headSegment.ay,dz=z-headSegment.az;
        const t=headSegment.lengthSq>1e-12?THREE.MathUtils.clamp((dx*headSegment.abx+dy*headSegment.aby+dz*headSegment.abz)/headSegment.lengthSq,0,1):0;
        const hx=x-(headSegment.ax+headSegment.abx*t),hy=y-(headSegment.ay+headSegment.aby*t),hz=z-(headSegment.az+headSegment.abz*t);
        if(hx*hx+hy*hy+hz*hz<=headGuardRadius*headGuardRadius)continue;
      }
      let nearest=Infinity,nearestSegment=null,nearestT=0,nearestCore=Infinity,nearestLeg=Infinity;
      for(const segment of sideSegments){
        const dx=x-segment.ax,dy=y-segment.ay,dz=z-segment.az;
        const t=segment.lengthSq>1e-12?THREE.MathUtils.clamp((dx*segment.abx+dy*segment.aby+dz*segment.abz)/segment.lengthSq,0,1):0;
        const distance=Math.hypot(x-(segment.ax+segment.abx*t),y-(segment.ay+segment.aby*t),z-(segment.az+segment.abz*t));
        if(distance<nearest){nearest=distance;nearestSegment=segment;nearestT=t;}
      }
      for(const segment of segments)if(segment.isCore&&!segment.isArmInfluence){
        const dx=x-segment.ax,dy=y-segment.ay,dz=z-segment.az;
        const t=segment.lengthSq>1e-12?THREE.MathUtils.clamp((dx*segment.abx+dy*segment.aby+dz*segment.abz)/segment.lengthSq,0,1):0;
        nearestCore=Math.min(nearestCore,Math.hypot(x-(segment.ax+segment.abx*t),y-(segment.ay+segment.aby*t),z-(segment.az+segment.abz*t)));
      }
      for(const segment of segments)if(/^(Left|Right)(UpperLeg|Knee|Ankle)$/.test(segment.name)){
        const dx=x-segment.ax,dy=y-segment.ay,dz=z-segment.az;
        const t=segment.lengthSq>1e-12?THREE.MathUtils.clamp((dx*segment.abx+dy*segment.aby+dz*segment.abz)/segment.lengthSq,0,1):0;
        nearestLeg=Math.min(nearestLeg,Math.hypot(x-(segment.ax+segment.abx*t),y-(segment.ay+segment.aby*t),z-(segment.az+segment.abz*t)));
      }
      // The surface-walk corridor is wider than the seed band. This lets a
      // connected sleeve inherit arm motion beyond the first few seed rows,
      // while the chain height, side and graph distance keep hats and torso
      // surfaces out of the walk.
      if(nearest>allowedRadius||!nearestSegment)continue;
      // At the armpit, the inner sleeve can sit closer to the torso than to
      // the arm centerline. Let the connected sleeve surface cross the
      // centerline-side cutoff only around the shoulder/upper-arm root. The
      // narrow height and core-distance tests below keep the bodice excluded.
      const nearArmRoot=/^(Left|Right)(Shoulder|UpperArm)$/.test(nearestSegment.name)
        &&(nearestSegment.name.endsWith('Shoulder')?nearestT>0.2:nearestT<0.38)
        &&nearest<=Math.max(rootSize*0.16,extent.y*0.075);
      const lowerSleeveCandidate=(lowerBodyVertex||hangingSleeveBand)
        &&(isSleeveComponent||hangingSleeveBand)
        &&nearest<=nearestCore+Math.max(rootSize*0.16,extent.y*0.035)
        &&nearestLeg+Math.max(rootSize*0.12,extent.y*0.025)>=nearest;
      const underarmSleeveCandidate=nearArmRoot
        &&nearest<=nearestCore+Math.max(rootSize*0.055,extent.y*0.015);
      if((!isSleeveComponent&&!lowerSleeveCandidate||lowerBodyVertex&&!lowerSleeveCandidate)&&!underarmSleeveCandidate
        &&nearest>nearestCore+rootSize*(lowerBodyVertex?0.025:0.045))continue;
      if(lowerBodyVertex&&nearestLeg+rootSize*0.045<nearest&&!lowerSleeveCandidate)continue;
      mask[vertex]=1;
      // A locally inferred hem corridor may continue from an adjacent surface
      // vertex already labelled to this arm, but cannot seed from lower
      // clothing on its own.
      if(hangingSleeveBand&&!isSleeveComponent){
        let touchesArmSeed=false;
        if(graph)for(let edge=graph.offsets[vertex];edge<graph.offsets[vertex+1]&&!touchesArmSeed;edge++){
          const neighbor=graph.neighbors[edge],neighborOffset=neighbor*boneCount;
          for(const armSegment of sideSegments){
            if(allowedInfluences[neighborOffset+armSegment.a]&&dense[neighborOffset+armSegment.a]>0.04
              ||allowedInfluences[neighborOffset+armSegment.b]&&dense[neighborOffset+armSegment.b]>0.04){touchesArmSeed=true;break;}
          }
        }
        const closeEnoughToSeedOnDetachedSleeve=lowerSleeveCandidate
          &&nearest<=Math.max(seedRadius,extent.y*0.29);
        if(!touchesArmSeed&&!closeEnoughToSeedOnDetachedSleeve)continue;
      }
      const shoulderRootSeed=/^(Left|Right)(Shoulder|UpperArm)$/.test(nearestSegment.name)
        &&(nearestSegment.name.endsWith('Shoulder')?nearestT>0.45:nearestT<0.78);
      const activeSeedRadius=shoulderRootSeed?shoulderSeedRadius:lowerSleeveCandidate?Math.max(seedRadius,extent.y*0.29):seedRadius;
      if(nearest>activeSeedRadius)continue;
      // Seed a narrow band of the sleeve even when it belongs to the same
      // connected mesh component as the torso. Require the arm chain to be at
      // least as close as the core, so hats and bodice surfaces stay untouched.
      const coreClearance=Math.max(rootSize*(shoulderRootSeed?0.035:lowerSleeveCandidate?0.16:0.025),
        lowerSleeveCandidate?extent.y*0.035:0,
        underarmSleeveCandidate?Math.max(rootSize*0.07,extent.y*0.018):0);
      if(nearest<=nearestCore+coreClearance){
        const baseArmAmount=lowerSleeveCandidate?0.90:shoulderRootSeed?0.54:0.72;
        const amount=baseArmAmount*Math.exp(-0.5*(nearest/activeSeedRadius)**2),offset=vertex*boneCount;
        for(let b=0;b<boneCount;b++)dense[offset+b]*=(1-amount);
        dense[offset+nearestSegment.a]+=amount*(1-nearestT);
        dense[offset+nearestSegment.b]+=amount*nearestT;
        allowedInfluences[offset+nearestSegment.a]=1;allowedInfluences[offset+nearestSegment.b]=1;
        normalizeWeights(dense,offset,boneCount);
      }
    }
    armCorridors.set(sideName,mask);
  }
  // Large phone meshes skip the memory-heavy surface graph. Keep the local
  // sleeve seeds above active there too; only the geodesic spreading needs it.
  if(!graph){for(let v=0;v<count;v++)normalizeWeights(dense,v*boneCount,boneCount);return;}
  const groupByVertex=new Array(count);
  for(const group of groups)for(const vertex of group)groupByVertex[vertex]=group;
  // Spread arm labels through adjacent surface vertices near the arm chain.
  // The side and chain corridor prevents the neighborhood walk from crossing
  // the armpit into the chest or continuing down the torso.
  const maxDistance=Math.max(rootSize*0.58,extent.y*0.27),sigma=Math.max(rootSize*0.29,extent.y*0.12,1e-5),spreadScale=0.80;
  let processedBones=0;
  for(const boneIndex of armBones){
    const boneName=BONE_DEFS[boneIndex].name,sideName=boneName.startsWith('Left')?'Left':'Right';
    const isUpperArmBone=boneName.endsWith('UpperArm');
    const boneMaxDistance=isUpperArmBone?Math.max(rootSize*0.22,extent.y*0.10):maxDistance;
    const boneSigma=isUpperArmBone?Math.max(rootSize*0.10,extent.y*0.055,1e-5):sigma;
    const boneSpreadScale=isUpperArmBone?0.38:spreadScale;
    const corridor=armCorridors.get(sideName);
    let seedStrength=0;
    for(let v=0;v<count;v++)if(corridor[v]&&allowedInfluences[v*boneCount+boneIndex])seedStrength=Math.max(seedStrength,dense[v*boneCount+boneIndex]);
    if(seedStrength<0.025)continue;
    const distances=new Float32Array(count);distances.fill(Infinity);
    const heap=[];
    const push=(vertex,distance)=>{
      let i=heap.length;heap.push([distance,vertex]);
      while(i>0){const parent=(i-1)>>1;if(heap[parent][0]<=distance)break;heap[i]=heap[parent];i=parent;}
      heap[i]=[distance,vertex];
    };
    const pop=()=>{
      const first=heap[0],last=heap.pop();
      if(heap.length){let i=0;while(true){let child=i*2+1;if(child>=heap.length)break;if(child+1<heap.length&&heap[child+1][0]<heap[child][0])child++;if(heap[child][0]>=last[0])break;heap[i]=heap[child];i=child;}heap[i]=last;}
      return first;
    };
    for(let v=0;v<count;v++)if(corridor[v]&&allowedInfluences[v*boneCount+boneIndex]){
      const seedGroup=groupByVertex[v];
      if(seedGroup){for(const member of seedGroup)if(corridor[member]&&distances[member]!==0){distances[member]=0;push(member,0);}}
      else if(distances[v]!==0){distances[v]=0;push(v,0);}
    }
    let visited=0;
    while(heap.length){
      const [distance,vertex]=pop();
      if(distance!==distances[vertex]||distance>boneMaxDistance)continue;
      for(let edge=graph.offsets[vertex];edge<graph.offsets[vertex+1];edge++){
        const neighbor=graph.neighbors[edge];
        if(!corridor[neighbor])continue;
        const dx=rootVertices[vertex*3]-rootVertices[neighbor*3];
        const dy=rootVertices[vertex*3+1]-rootVertices[neighbor*3+1];
        const dz=rootVertices[vertex*3+2]-rootVertices[neighbor*3+2];
        const nextDistance=distance+Math.hypot(dx,dy,dz);
        if(nextDistance<distances[neighbor]&&nextDistance<=boneMaxDistance){distances[neighbor]=nextDistance;push(neighbor,nextDistance);}
      }
      if(++visited%4096===0){setStatus(`袖のウェイトをメッシュ表面に沿って伝えています… ${processedBones+1}/${armBones.size}`);await new Promise(resolve=>requestAnimationFrame(resolve));}
    }
    for(let v=0;v<count;v++){
      const distance=distances[v];if(!Number.isFinite(distance)||distance<=1e-7)continue;
      const influence=seedStrength*boneSpreadScale*Math.exp(-0.5*(distance/boneSigma)**2);
      const offset=v*boneCount;
      if(influence>dense[offset+boneIndex])dense[offset+boneIndex]=influence;
      allowedInfluences[offset+boneIndex]=1;
    }
    processedBones++;
  }
  for(let v=0;v<count;v++)normalizeWeights(dense,v*boneCount,boneCount);
}

async function generateMeshWeights(entry,bonesByName,rootSize){
  const protectedVertices=getProtectedVertices();
  const mesh=entry.mesh, geometry=entry.geometry.clone();
  geometry.deleteAttribute('skinIndex');geometry.deleteAttribute('skinWeight');
  const sourcePositions=geometry.attributes.position;
  const count=sourcePositions.count,boneCount=BONE_DEFS.length;
  const referenceIndex=geometry.getAttribute('_mmd_reference_index');
  const referenceWeight=geometry.getAttribute('_mmd_reference_weight');
  geometry.deleteAttribute('_mmd_reference_index');
  geometry.deleteAttribute('_mmd_reference_weight');
  if(entry.useMmdReference&&referenceIndex?.count===count&&referenceWeight?.count===count){
    const names=entry.referenceBoneNames;
    const targetByName=new Map(BONE_DEFS.map((bone,index)=>[bone.name,index]));
    const remap=names.map(name=>targetByName.get(name));
    if(remap.some(index=>index==null))throw new Error('PMXの参照ボーンと編集用ボーンが一致しません。');
    const indices=new Uint16Array(count*4),weights=new Float32Array(count*4);
    const assignments=protectedVertices.get(entry);
    for(let vertex=0;vertex<count;vertex++){
      const ids=[referenceIndex.getX(vertex),referenceIndex.getY(vertex),referenceIndex.getZ(vertex),referenceIndex.getW(vertex)];
      const amounts=[referenceWeight.getX(vertex),referenceWeight.getY(vertex),referenceWeight.getZ(vertex),referenceWeight.getW(vertex)];
      const values=new Map();
      for(let slot=0;slot<4;slot++){
        const bone=remap[ids[slot]],value=amounts[slot];
        if(bone!=null&&value>0)values.set(bone,(values.get(bone)||0)+value);
      }
      const assignment=assignments?.get(vertex),assigned=assignment?targetByName.get(assignment.boneName):null;
      if(assigned!=null){
        const strength=THREE.MathUtils.clamp(assignment.strength,0,1);
        for(const [bone,value] of values)values.set(bone,value*(1-strength));
        values.set(assigned,(values.get(assigned)||0)+strength);
      }
      const top=[...values].sort((a,b)=>b[1]-a[1]).slice(0,4);
      let sum=top.reduce((total,item)=>total+item[1],0);
      if(sum<=1e-8){top.push([0,1]);sum=1;}
      for(let slot=0;slot<4;slot++){
        const item=top[slot]||[0,0];indices[vertex*4+slot]=item[0];weights[vertex*4+slot]=item[1]/sum;
      }
    }
    geometry.setAttribute('skinIndex',new THREE.Uint16BufferAttribute(indices,4));
    geometry.setAttribute('skinWeight',new THREE.Float32BufferAttribute(weights,4));
    return {geometry,armSurfaceComponentCount:0,footRegionVertexCount:0};
  }
  const rootVertices=entry.rootPositions;
  const modelBounds=modelLocalBounds(),modelCenter=modelBounds.getCenter(new THREE.Vector3()),modelExtent=modelBounds.getSize(new THREE.Vector3());
  const hipY=BONE_DEFS.find(bone=>bone.name==='hip')?.position?.y??modelBounds.min.y+modelExtent.y*0.46;
  const indexByName=new Map(BONE_DEFS.map((bone,index)=>[bone.name,index]));
  const segmentData=BONE_DEFS.map((bone,index)=>{
    if(!bone.parent||!indexByName.has(bone.parent))return null;
    const a=indexByName.get(bone.parent),start=BONE_DEFS[a].position,end=bone.position;
    const abx=end.x-start.x,aby=end.y-start.y,abz=end.z-start.z;
    const childName=bone.name;
    const namedDistalLimb=/^(Left|Right)(UpperArm|Elbow|Wrist|UpperLeg|Knee|Ankle)$/.test(childName);
    const midpointX=(start.x+end.x)*0.5,midpointY=(start.y+end.y)*0.5;
    const centralSpine=Math.abs(midpointX-modelCenter.x)<=Math.max(modelExtent.x*0.14,rootSize*0.03)
      &&midpointY>=modelBounds.min.y+modelExtent.y*0.28
      &&midpointY<=modelBounds.max.y-modelExtent.y*0.12;
    const isCore=['supine','chest','neck','head'].includes(childName)||(!namedDistalLimb&&centralSpine);
    const isDistalLimb=namedDistalLimb
      ||(!isCore&&(midpointY<modelBounds.min.y+modelExtent.y*0.58
        ||Math.abs(midpointX-modelCenter.x)>Math.max(modelExtent.x*0.18,rootSize*0.04)));
    const isArmLimb=/^(Left|Right)(UpperArm|Elbow|Wrist)$/.test(childName)
      ||(!namedDistalLimb&&isDistalLimb&&midpointY>=modelBounds.min.y+modelExtent.y*0.48
        &&Math.abs(midpointX-modelCenter.x)>Math.max(modelExtent.x*0.18,rootSize*0.04));
    const isArmInfluence=isArmLimb||/^(Left|Right)Shoulder$/.test(childName);
    const isFootInfluence=/^(Left|Right)Ankle$/.test(childName);
    return {name:childName,a,b:index,ax:start.x,ay:start.y,az:start.z,bx:end.x,by:end.y,bz:end.z,abx,aby,abz,lengthSq:abx*abx+aby*aby+abz*abz,isDistalLimb,isCore,isArmLimb,isArmInfluence,isFootInfluence};
  }).filter(Boolean);
  if(!segmentData.length)throw new Error('ボーン間のつながりを作れません。親子関係を確認してください。');
  const upperArmSegments=new Map(segmentData.filter(segment=>/^(Left|Right)UpperArm$/.test(segment.name)).map(segment=>[segment.name,segment]));
  const shoulderSegments=new Map(segmentData.filter(segment=>/^(Left|Right)Shoulder$/.test(segment.name)).map(segment=>[segment.name,segment]));
  const directSegmentAdj=segmentData.map((segment,index)=>segmentData.map((other,j)=>j!==index&&(segment.a===other.a||segment.a===other.b||segment.b===other.a||segment.b===other.b)?j:-1).filter(j=>j>=0));
  const influenceReach=segment=>{
    const length=Math.sqrt(segment.lengthSq);
    if(segment.isArmLimb)return Math.max(rootSize*0.08,length*0.35);
    if(segment.isDistalLimb)return Math.max(rootSize*0.035,length*0.35);
    return Math.max(rootSize*0.04,length*0.4);
  };
  const shoulderSegmentApplies=(segment,px,py,pz)=>{
    if(!/Shoulder$/.test(segment.name))return true;
    const sideName=segment.name.startsWith('Left')?'Left':'Right',side=sideSignForName(sideName,modelCenter.x);
    const shoulderLateral=Math.abs((segment.ax+segment.bx)*0.5-modelCenter.x);
    const shoulder=shoulderSegments.get(segment.name);
    const shoulderPatchRadius=Math.max(rootSize*0.18,modelExtent.y*0.075);
    const dxShoulder=shoulder?px-shoulder.bx:Infinity,dyShoulder=shoulder?py-shoulder.by:Infinity,dzShoulder=shoulder?pz-shoulder.bz:Infinity;
    const nearShoulder=dxShoulder*dxShoulder+dyShoulder*dyShoulder+dzShoulder*dzShoulder<=shoulderPatchRadius*shoulderPatchRadius;
    if(!nearShoulder&&(px-modelCenter.x)*side<Math.max(modelExtent.x*0.08,shoulderLateral*0.7))return false;
    // Expand shoulder influence along the child upper-arm surface only. The
    // chest-side region keeps the narrow original radius, so the torso does
    // not inherit the added shoulder motion.
    const upperArm=upperArmSegments.get(`${sideName}UpperArm`);
    if(upperArm){
      const dx=px-upperArm.ax,dy=py-upperArm.ay,dz=pz-upperArm.az;
      const t=upperArm.lengthSq>1e-12?THREE.MathUtils.clamp((dx*upperArm.abx+dy*upperArm.aby+dz*upperArm.abz)/upperArm.lengthSq,0,1):0;
      const ox=px-(upperArm.ax+upperArm.abx*t),oy=py-(upperArm.ay+upperArm.aby*t),oz=pz-(upperArm.az+upperArm.abz*t);
      const armSideReach=Math.max(rootSize*0.16,Math.sqrt(upperArm.lengthSq)*0.66);
      if(ox*ox+oy*oy+oz*oz<=armSideReach*armSideReach)return true;
    }
    const dx=px-segment.ax,dy=py-segment.ay,dz=pz-segment.az;
    const t=segment.lengthSq>1e-12?THREE.MathUtils.clamp((dx*segment.abx+dy*segment.aby+dz*segment.abz)/segment.lengthSq,0,1):0;
    const ox=px-(segment.ax+segment.abx*t),oy=py-(segment.ay+segment.aby*t),oz=pz-(segment.az+segment.abz*t);
    const reach=Math.max(rootSize*0.07,Math.sqrt(segment.lengthSq)*0.35);
    return ox*ox+oy*oy+oz*oz<=reach*reach;
  };
  // The surface graph now uses compact typed adjacency buffers, so phones can
  // keep topology-aware weights for ordinary meshes without the old Map-heavy
  // memory spike. Retain the fallback only for exceptionally dense meshes.
  const phoneViewport=window.matchMedia('(max-width:760px)').matches;
  const lightweightPhoneMode=phoneViewport&&count>160000;
  const skipCoincidentGroups=phoneViewport&&count>60000;
  if(!lightweightPhoneMode)setStatus('独立した袖や服のパーツを確認しています…');
  const diffusionGraph=lightweightPhoneMode?null:await makeSurfaceDiffusionGraph(geometry,rootVertices,count);
  entry.finalSurfaceGraph=diffusionGraph;
  const armSurfaceComponents=diffusionGraph?classifyArmSurfaceComponents(diffusionGraph,segmentData,rootVertices,modelBounds,rootSize):null;
  const armSurfaceComponentCount=armSurfaceComponents?armSurfaceComponents.reduce((sum,flag)=>sum+flag,0):0;
  const headBoneY=BONE_DEFS.find(bone=>bone.name==='head')?.position?.y??modelBounds.max.y;
  const armFreeHeadY=Math.max(modelBounds.min.y+modelExtent.y*0.76,headBoneY-rootSize*0.16);
  const headSegment=segmentData.find(segment=>segment.name==='head');
  const headProtectRadius=Math.max(rootSize*0.08,headSegment?Math.sqrt(headSegment.lengthSq)*0.55:0);
  // Only exempt the actual shoulder socket from the coarse high-y head guard.
  // A broad sphere here also exempted the side torso and let it inherit arm
  // weights when the arm was raised.
  const shoulderHeadGuardRadius=Math.max(rootSize*0.10,modelExtent.y*0.085);
  const footHorizontalRadius=Math.max(rootSize*0.08,Math.max(modelExtent.x,modelExtent.z)*0.28);
  const sigma=Math.max(rootSize*0.025,1e-5),maxGap=rootSize*0.02;
  let dense=new Float32Array(count*boneCount);
  const allowedInfluences=new Uint8Array(count*boneCount),fallbackBones=new Uint32Array(count);
  const hitDistances=new Float32Array(segmentData.length),hitParameters=new Float32Array(segmentData.length);
  let footRegionVertexCount=0;
  for(let v=0;v<count;v++){
    if(v>0&&v%4096===0){setStatus(`ウェイトを計算しています… ${Math.floor(v/count*100)}%`);await new Promise(resolve=>requestAnimationFrame(resolve));}
    const px=rootVertices[v*3],py=rootVertices[v*3+1],pz=rootVertices[v*3+2];
    const component=diffusionGraph?.componentIds?.[v];
    let nearShoulderRoot=false;
    for(const segment of shoulderSegments.values()){
      const dx=px-segment.bx,dy=py-segment.by,dz=pz-segment.bz;
      if(dx*dx+dy*dy+dz*dz<=shoulderHeadGuardRadius*shoulderHeadGuardRadius){nearShoulderRoot=true;break;}
    }
    let isHeadRegion=false;
    if(!isHeadRegion&&!nearShoulderRoot&&headSegment){
      const hx=px-headSegment.ax,hy=py-headSegment.ay,hz=pz-headSegment.az;
      const ht=headSegment.lengthSq>1e-12?THREE.MathUtils.clamp((hx*headSegment.abx+hy*headSegment.aby+hz*headSegment.abz)/headSegment.lengthSq,0,1):0;
      const hdx=px-(headSegment.ax+headSegment.abx*ht),hdy=py-(headSegment.ay+headSegment.aby*ht),hdz=pz-(headSegment.az+headSegment.abz*ht);
      isHeadRegion=hdx*hdx+hdy*hdy+hdz*hdz<=headProtectRadius*headProtectRadius;
    }
    const armSurfaceComponent=!isHeadRegion&&component!=null&&component>=0&&armSurfaceComponents?.[component]===1;
    let armSurfaceSide=sideNameForX(px,modelCenter.x)||'Left';
    let surfaceArmDistance=Infinity,surfaceCoreDistance=Infinity;
    for(const segment of segmentData){
      const dx=px-segment.ax,dy=py-segment.ay,dz=pz-segment.az;
      const t=segment.lengthSq>1e-12?THREE.MathUtils.clamp((dx*segment.abx+dy*segment.aby+dz*segment.abz)/segment.lengthSq,0,1):0;
      const distance=Math.hypot(px-(segment.ax+segment.abx*t),py-(segment.ay+segment.aby*t),pz-(segment.az+segment.abz*t));
      if(segment.isArmLimb&&distance<surfaceArmDistance){
        surfaceArmDistance=distance;armSurfaceSide=segment.name.startsWith('Left')?'Left':'Right';
      }else if(segment.isCore&&!segment.isArmInfluence)surfaceCoreDistance=Math.min(surfaceCoreDistance,distance);
    }
    const armSurface=armSurfaceComponent&&surfaceArmDistance<=Math.max(rootSize*0.46,modelExtent.y*0.24)
      &&surfaceArmDistance<=surfaceCoreDistance+Math.max(rootSize*0.07,modelExtent.y*0.03);
    const localSleeveSurface=!isHeadRegion
      &&surfaceArmDistance<=Math.max(rootSize*0.24,modelExtent.y*0.14)
      &&surfaceArmDistance<=surfaceCoreDistance+Math.max(rootSize*0.035,modelExtent.y*0.02);
    const armSurfaceForWeights=armSurface||localSleeveSurface;
    let primaryIndex=-1,primaryT=0,nearestDistance=Infinity;
    let coreIndex=-1,coreT=0,coreDistance=Infinity;
    for(let s=0;s<segmentData.length;s++){
      const seg=segmentData[s];
      // Sleeve surfaces must not inherit the parent chest weight through the
      // chest-to-shoulder segment. The upper-arm segment begins at the
      // shoulder bone and keeps the sleeve connected to the movable arm chain.
      if(armSurfaceForWeights&&(!seg.isArmLimb||!seg.name.startsWith(armSurfaceSide)))continue;
      if(isHeadRegion&&seg.isArmInfluence)continue;
      if(!shoulderSegmentApplies(seg,px,py,pz))continue;
      const dx=px-seg.ax,dy=py-seg.ay,dz=pz-seg.az;
      const t=seg.lengthSq>1e-12?THREE.MathUtils.clamp((dx*seg.abx+dy*seg.aby+dz*seg.abz)/seg.lengthSq,0,1):0;
      const cx=seg.ax+seg.abx*t,cy=seg.ay+seg.aby*t,cz=seg.az+seg.abz*t;
      const ox=px-cx,oy=py-cy,oz=pz-cz,distance=Math.sqrt(ox*ox+oy*oy+oz*oz);
      hitDistances[s]=distance;hitParameters[s]=t;
      if(distance<nearestDistance){nearestDistance=distance;primaryIndex=s;primaryT=t;}
      if(!armSurfaceForWeights&&seg.isCore&&distance<coreDistance){coreDistance=distance;coreIndex=s;coreT=t;}
    }
    // The simplified rig has no toe bone. Vertices immediately below and near
    // an ankle must therefore follow that ankle instead of falling back to hip
    // or torso weights, which leaves the toes stretched in place.
    let footSegmentIndex=-1,footHorizontalDistance=Infinity,footBlendT=1;
    for(let s=0;s<segmentData.length;s++){
      const seg=segmentData[s];if(!seg.isFootInfluence)continue;
      const dx=px-seg.ax,dy=py-seg.ay,dz=pz-seg.az;
      const rawT=seg.lengthSq>1e-12?(dx*seg.abx+dy*seg.aby+dz*seg.abz)/seg.lengthSq:1;
      if(rawT<0.90)continue;
      const closestX=seg.ax+seg.abx*rawT,closestY=seg.ay+seg.aby*rawT,closestZ=seg.az+seg.abz*rawT;
      const ox=px-closestX,oy=py-closestY,oz=pz-closestZ,radialDistance=Math.hypot(ox,oy,oz);
      if(radialDistance<=footHorizontalRadius&&radialDistance<footHorizontalDistance){
        footSegmentIndex=s;footHorizontalDistance=radialDistance;footBlendT=THREE.MathUtils.clamp((rawT-0.90)/0.10,0,1);
      }
    }
    const isFootRegion=footSegmentIndex>=0;
    if(isFootRegion){footRegionVertexCount++;primaryIndex=footSegmentIndex;primaryT=footBlendT;nearestDistance=footHorizontalDistance;}
    // Do not let a leg or forearm capture remote clothing/accessories merely
    // because it is the nearest of all bones. If it is outside the segment's
    // local reach, anchor it to the closest torso segment instead.
    if(!isFootRegion&&!armSurfaceForWeights&&segmentData[primaryIndex].isDistalLimb){
      const limbReach=influenceReach(segmentData[primaryIndex]);
      if(nearestDistance>limbReach&&coreIndex>=0){primaryIndex=coreIndex;primaryT=coreT;nearestDistance=coreDistance;}
    }
    const base=segmentData[primaryIndex],offset=v*boneCount;
    dense[offset+base.a]+=1-primaryT;dense[offset+base.b]+=primaryT;
    allowedInfluences[offset+base.a]=1;allowedInfluences[offset+base.b]=1;
    fallbackBones[v]=primaryT<0.5?base.a:base.b;
    let secondaryIndex=-1,bestGap=Infinity,secondaryGapLimit=maxGap;
    const primarySegment=segmentData[primaryIndex];
    for(const candidate of (isFootRegion?[]:directSegmentAdj[primaryIndex])){
      const candidateSegment=segmentData[candidate];
      if(isHeadRegion&&candidateSegment.isArmInfluence)continue;
      if(!shoulderSegmentApplies(candidateSegment,px,py,pz))continue;
      const primaryIsArm=primarySegment.isArmLimb||/Shoulder$/.test(primarySegment.name);
      const candidateIsArm=candidateSegment.isArmLimb||/Shoulder$/.test(candidateSegment.name);
      // Keep arm weights on the arm chain. The shoulder is the only narrow
      // bridge allowed between torso and arm; two-hop neighbors caused sleeve,
      // chest and back vertices to inherit arm motion.
      if(primaryIsArm&&!candidateIsArm)continue;
      if(!primaryIsArm&&candidateIsArm&&!(/Shoulder$/.test(candidateSegment.name)&&['chest','neck'].includes(primarySegment.name)))continue;
      const candidateReach=influenceReach(candidateSegment);
      if(candidateSegment.isDistalLimb&&hitDistances[candidate]>candidateReach)continue;
      const gap=hitDistances[candidate]-nearestDistance;
      const shoulderRootBridge=/Shoulder$/.test(candidateSegment.name)&&['chest','neck'].includes(primarySegment.name);
      const gapLimit=shoulderRootBridge?rootSize*0.055:maxGap;
      if(gap<bestGap&&gap<=gapLimit){bestGap=gap;secondaryIndex=candidate;secondaryGapLimit=gapLimit;}
    }
    if(secondaryIndex>=0&&bestGap<=secondaryGapLimit&&hitDistances[secondaryIndex]<=nearestDistance*1.15+rootSize*0.005){
      const seg=segmentData[secondaryIndex],t=hitParameters[secondaryIndex];
      let amount=Math.min(0.3,Math.exp(-(bestGap*bestGap)/(2*sigma*sigma)));
      const shoulderBridge=/Shoulder$/.test(seg.name)&&['chest','neck'].includes(primarySegment.name);
      const shoulderArmBlend=/Shoulder$/.test(seg.name)&&primarySegment.isArmLimb;
      if(shoulderBridge)amount=Math.min(0.27,Math.max(amount,0.16));
      else if(shoulderArmBlend)amount=Math.min(0.34,Math.max(amount,0.22));
      else if(primarySegment.isArmLimb!==seg.isArmLimb||/Shoulder$/.test(primarySegment.name)!==/Shoulder$/.test(seg.name))amount=Math.min(amount,0.08);
      dense[offset+seg.a]+=amount*(1-t);dense[offset+seg.b]+=amount*t;
      allowedInfluences[offset+seg.a]=1;allowedInfluences[offset+seg.b]=1;
    }
    normalizeWeights(dense,offset,boneCount);
  }

  // Only weld coincident vertices when their surface normals agree. This
  // keeps separate garment layers and sharp seams from sharing bone weights.
  const groups=skipCoincidentGroups?[]:coincidentVertexGroups(rootVertices,rootSize,entry.rootNormals);
  // Identify connected jacket surfaces that reach the chest and hang below
  // the hip without continuing down the leg. Keep this information through
  // the final seam pass, which can otherwise reintroduce knee weights.
  entry.torsoGarmentVertices=null;
  if(diffusionGraph){
    const ids=diffusionGraph.componentIds,n=diffusionGraph.componentCenters.length;
    const parents=Int32Array.from({length:n},(_,i)=>i);
    const find=i=>{while(parents[i]!==i){parents[i]=parents[parents[i]];i=parents[i];}return i;};
    for(const group of groups){
      const first=ids[group[0]];
      for(const v of group){const a=find(first),b=find(ids[v]);if(a!==b)parents[b]=a;}
    }
    const minY=new Float64Array(n).fill(Infinity),maxY=new Float64Array(n).fill(-Infinity);
    for(let v=0;v<count;v++){
      const id=find(ids[v]),y=rootVertices[v*3+1];
      minY[id]=Math.min(minY[id],y);maxY[id]=Math.max(maxY[id],y);
    }
    const kneeYs=BONE_DEFS.filter(b=>/^(Left|Right)Knee$/.test(b.name)).map(b=>b.position.y);
    const kneeY=kneeYs.length?Math.max(...kneeYs):modelBounds.min.y+modelExtent.y*0.25;
    const chestY=BONE_DEFS.find(b=>b.name==='chest').position.y;
    const mask=new Uint8Array(count);
    for(let v=0;v<count;v++){
      const id=find(ids[v]);
      if(maxY[id]>=chestY-modelExtent.y*0.04&&minY[id]<hipY
        &&minY[id]>kneeY+modelExtent.y*0.025)mask[v]=1;
    }
    entry.torsoGarmentVertices=mask;
  }
  await extendArmWeightsOverSurface(dense,allowedInfluences,diffusionGraph,armSurfaceComponents,groups,segmentData,rootVertices,rootSize,count,boneCount);
  let next=new Float32Array(dense.length);
  const diffusionIterations=count<20000?10:count<80000?8:6;
  for(let iteration=0;diffusionGraph&&iteration<diffusionIterations;iteration++){
    for(let v=0;v<count;v++){
      if(v>0&&v%8192===0)await new Promise(resolve=>requestAnimationFrame(resolve));
      const offset=v*boneCount,edgeStart=diffusionGraph.offsets[v],edgeEnd=diffusionGraph.offsets[v+1];
      if(edgeStart===edgeEnd){next.set(dense.subarray(offset,offset+boneCount),offset);continue;}
      const self=.55,neighborMix=.45;
      for(let b=0;b<boneCount;b++){
        if(!allowedInfluences[offset+b]){next[offset+b]=0;continue;}
        let value=dense[offset+b]*self;
        for(let edge=edgeStart;edge<edgeEnd;edge++)value+=dense[diffusionGraph.neighbors[edge]*boneCount+b]*diffusionGraph.weights[edge]*neighborMix;
        next[offset+b]=value;
      }
      normalizeAllowedWeights(next,offset,offset,boneCount,allowedInfluences,fallbackBones[v]);
    }
    for(const group of groups){
      const groupMask=new Uint8Array(boneCount);
      for(const v of group)for(let b=0;b<boneCount;b++)if(allowedInfluences[v*boneCount+b])groupMask[b]=1;
      for(const v of group)for(let b=0;b<boneCount;b++)if(groupMask[b])allowedInfluences[v*boneCount+b]=1;
      for(let b=0;b<boneCount;b++){
        let sum=0;for(const v of group)sum+=next[v*boneCount+b];
        const average=sum/group.length;for(const v of group)next[v*boneCount+b]=average;
      }
      for(const v of group)normalizeWeights(next,v*boneCount,boneCount);
    }
    [dense,next]=[next,dense];
  }
  // Reapply a compact shoulder patch after surface smoothing so the shoulder
  // seam cannot be averaged back into the chest weights.
  const shoulderPatchRadius=Math.max(rootSize*0.18,modelExtent.y*0.13);
  const armBoneIndices=new Set(BONE_DEFS.map((bone,index)=>/^(Left|Right)(Shoulder|UpperArm|Elbow|Wrist)$/.test(bone.name)?index:-1).filter(index=>index>=0));
  const lowerBodyArmClearance=Math.max(rootSize*0.055,modelExtent.y*0.05);
  const lowerBodyCoreMargin=Math.max(rootSize*0.025,modelExtent.y*0.02);
  const armMinYBySide=new Map(['Left','Right'].map(sideName=>{
    const sideSegments=segmentData.filter(segment=>segment.isArmInfluence&&segment.name.startsWith(sideName));
    return [sideName,sideSegments.length?Math.min(...sideSegments.flatMap(segment=>[segment.ay,segment.by])):hipY];
  }));
  for(let v=0;v<count;v++){
    const px=rootVertices[v*3],py=rootVertices[v*3+1],pz=rootVertices[v*3+2],offset=v*boneCount;
    const component=diffusionGraph?.componentIds?.[v];
    const isSleeveComponent=component!=null&&component>=0&&armSurfaceComponents?.[component]===1;
    let closestArmDistance=Infinity,closestCoreDistance=Infinity,closestLegDistance=Infinity;
    let closestArmSegment=null,closestArmT=0;
    for(const segment of segmentData){
      const isLeg=/^(Left|Right)(UpperLeg|Knee|Ankle)$/.test(segment.name);
      if(!segment.isArmInfluence&&!(segment.isCore&&!segment.isArmInfluence)&&!isLeg)continue;
      const dx=px-segment.ax,dy=py-segment.ay,dz=pz-segment.az;
      const t=segment.lengthSq>1e-12?THREE.MathUtils.clamp((dx*segment.abx+dy*segment.aby+dz*segment.abz)/segment.lengthSq,0,1):0;
      const distance=Math.hypot(px-(segment.ax+segment.abx*t),py-(segment.ay+segment.aby*t),pz-(segment.az+segment.abz*t));
      if(segment.isArmInfluence&&distance<closestArmDistance){closestArmDistance=distance;closestArmSegment=segment;closestArmT=t;}
      if(segment.isCore&&!segment.isArmInfluence)closestCoreDistance=Math.min(closestCoreDistance,distance);
      if(isLeg)closestLegDistance=Math.min(closestLegDistance,distance);
    }
    const coreWins=closestArmDistance>closestCoreDistance+lowerBodyCoreMargin;
    const lowerBodyVertex=py<hipY+modelExtent.y*0.04;
    const hemSide=closestArmSegment?sideSignForName(closestArmSegment.name.startsWith('Left')?'Left':'Right',modelCenter.x):-1;
    const hemArmMinY=armMinYBySide.get(hemSide===1?'Left':'Right');
    const localHangingSleeveBand=(px-modelCenter.x)*hemSide>=Math.max(rootSize*0.045,modelExtent.x*0.09)
      &&py<hemArmMinY-modelExtent.y*0.025&&py>=hipY-modelExtent.y*0.17;
    const expectedArmSide=sideNameForX(px,modelCenter.x)||'Left';
    const localSleeveNearArm=closestArmSegment?.name.startsWith(expectedArmSide)
      &&Math.abs(px-modelCenter.x)>=Math.max(modelExtent.x*0.08,rootSize*0.025)
      &&py>=hipY-modelExtent.y*0.015&&py<=armFreeHeadY
      &&closestArmDistance<=Math.max(rootSize*0.64,modelExtent.y*0.38)
      &&closestArmDistance<=closestCoreDistance+Math.max(rootSize*0.16,modelExtent.y*0.035);
    const sleeveHemNearArm=((isSleeveComponent
      &&closestArmDistance<=Math.max(rootSize*0.64,modelExtent.y*0.38)
      &&closestArmDistance<=closestCoreDistance+Math.max(rootSize*0.16,modelExtent.y*0.035)
      &&(!lowerBodyVertex||closestArmDistance<=closestLegDistance+Math.max(rootSize*0.12,modelExtent.y*0.025)))
      ||localSleeveNearArm)
      ||(localHangingSleeveBand&&closestArmSegment
        &&closestArmDistance<=closestCoreDistance+Math.max(rootSize*0.16,modelExtent.y*0.035)
        &&closestArmDistance<=closestLegDistance+Math.max(rootSize*0.12,modelExtent.y*0.025)
        &&dense[offset+closestArmSegment.a]+dense[offset+closestArmSegment.b]>0.04);
    const sleeveStillNearArm=sleeveHemNearArm;
    const underarmSleeveNearArm=closestArmSegment
      &&/^(Left|Right)(Shoulder|UpperArm)$/.test(closestArmSegment.name)
      &&(closestArmSegment.name.endsWith('Shoulder')?closestArmT>0.15:closestArmT<0.48)
      &&(px-modelCenter.x)*sideSignForName(closestArmSegment.name.startsWith('Left')?'Left':'Right',modelCenter.x)<Math.max(rootSize*0.045,modelExtent.x*0.09)
      &&closestArmDistance<=Math.max(rootSize*0.22,modelExtent.y*0.105)
      &&closestArmDistance<=closestCoreDistance+Math.max(rootSize*0.11,modelExtent.y*0.025);
    const legOwnsLowerSurface=lowerBodyVertex&&closestLegDistance+Math.max(rootSize*0.045,modelExtent.y*0.035)<closestArmDistance;
    if((coreWins&&!sleeveStillNearArm&&!underarmSleeveNearArm)||(legOwnsLowerSurface&&!sleeveHemNearArm)){
      for(const boneIndex of armBoneIndices)dense[offset+boneIndex]=0;
      normalizeWeights(dense,offset,boneCount);
    }
    if(headSegment){
      const hx=px-headSegment.ax,hy=py-headSegment.ay,hz=pz-headSegment.az;
      const ht=headSegment.lengthSq>1e-12?THREE.MathUtils.clamp((hx*headSegment.abx+hy*headSegment.aby+hz*headSegment.abz)/headSegment.lengthSq,0,1):0;
      const headDistance=Math.hypot(px-(headSegment.ax+headSegment.abx*ht),py-(headSegment.ay+headSegment.aby*ht),pz-(headSegment.az+headSegment.abz*ht));
      if(headDistance<=headProtectRadius&&headDistance<Math.max(rootSize*0.22,modelExtent.y*0.18)){
        let nearestArm=Infinity;
        for(const segment of segmentData)if(segment.isArmInfluence){
          const dx=px-segment.ax,dy=py-segment.ay,dz=pz-segment.az;
          const t=segment.lengthSq>1e-12?THREE.MathUtils.clamp((dx*segment.abx+dy*segment.aby+dz*segment.abz)/segment.lengthSq,0,1):0;
          nearestArm=Math.min(nearestArm,Math.hypot(px-(segment.ax+segment.abx*t),py-(segment.ay+segment.aby*t),pz-(segment.az+segment.abz*t)));
        }
        if(headDistance<=nearestArm+Math.max(rootSize*0.07,modelExtent.y*0.05)){
          for(const boneIndex of armBoneIndices)dense[offset+boneIndex]=0;
          normalizeWeights(dense,offset,boneCount);
        }
      }
    }
    if(py<hipY+modelExtent.y*0.04){
      // Keep a hanging sleeve tip when it remains closer to the arm than the
      // torso, but remove arm weights from lower-body fabric near the core.
      if(((closestArmDistance>lowerBodyArmClearance&&closestArmDistance>closestCoreDistance+lowerBodyCoreMargin)||legOwnsLowerSurface)&&!sleeveHemNearArm){
        for(const boneIndex of armBoneIndices)dense[offset+boneIndex]=0;
        normalizeWeights(dense,offset,boneCount);
      }
    }
    for(const sideName of ['Left','Right']){
      const side=sideSignForName(sideName,modelCenter.x),shoulder=shoulderSegments.get(`${sideName}Shoulder`),upperArm=upperArmSegments.get(`${sideName}UpperArm`);
      if(!shoulder||!upperArm)continue;
      const shoulderLateral=Math.abs(shoulder.bx-modelCenter.x);
      // Keep the added shoulder influence on the outer shoulder/deltoid. The
      // inner side is the torso flank and must stay on the core chain.
      if((px-modelCenter.x)*side<shoulderLateral*0.86)continue;
      const distance=Math.hypot(px-shoulder.bx,py-shoulder.by,pz-shoulder.bz);
      if(distance>=shoulderPatchRadius)continue;
      if(!closestArmSegment||!closestArmSegment.name.startsWith(sideName))continue;
      // The deltoid cap sits between the torso and upper-arm centerlines, so a
      // strict nearest-arm test rejects the shoulder cap itself. The side and
      // local-radius guards already isolate this patch from the opposite arm.
      const headJoint=BONE_DEFS.find(bone=>bone.name==='head')?.position;
      if(headJoint&&Math.hypot(px-headJoint.x,py-headJoint.y,pz-headJoint.z)<=Math.max(modelExtent.y*0.12,rootSize*0.08))continue;
      // The shoulder patch is anchored to the placed joint itself. Do not
      // reject it merely because the chest segment is geometrically closer;
      // that comparison was suppressing the shoulder on one side of posed or
      // asymmetric models.
      const shoulderFalloff=THREE.MathUtils.clamp(1-distance/shoulderPatchRadius,0,1);
      const blend=0.28*shoulderFalloff*shoulderFalloff*(3-2*shoulderFalloff),shoulderBone=shoulder.b,upperArmBone=upperArm.b;
      for(let b=0;b<boneCount;b++)dense[offset+b]*=(1-blend);
      dense[offset+shoulderBone]+=blend*0.62;
      dense[offset+upperArmBone]+=blend*0.38;
      normalizeWeights(dense,offset,boneCount);
    }
    // Give both legs a smooth transition at the knee: thigh-only influence
    // above it, lower-leg influence below it, with a narrow blended hinge.
    for(const sideName of ['Left','Right']){
      const upperLeg=BONE_DEFS.find(bone=>bone.name===`${sideName}UpperLeg`),knee=BONE_DEFS.find(bone=>bone.name===`${sideName}Knee`),ankle=BONE_DEFS.find(bone=>bone.name===`${sideName}Ankle`);
      if(!upperLeg?.position||!knee?.position||!ankle?.position)continue;
      const thighDirection=knee.position.clone().sub(upperLeg.position).normalize();
      const calfDirection=ankle.position.clone().sub(knee.position).normalize();
      const kneeAxis=thighDirection.add(calfDirection).normalize();
      const axisScale=(knee.position.distanceTo(upperLeg.position)+ankle.position.distanceTo(knee.position))*0.5;
      const axisX=kneeAxis.x*axisScale,axisY=kneeAxis.y*axisScale,axisZ=kneeAxis.z*axisScale;
      const axisLength=Math.hypot(axisX,axisY,axisZ);if(axisLength<1e-8)continue;
      const nx=axisX/axisLength,ny=axisY/axisLength,nz=axisZ/axisLength;
      const relX=px-knee.position.x,relY=py-knee.position.y,relZ=pz-knee.position.z;
      const along=relX*nx+relY*ny+relZ*nz;
      const radial=Math.hypot(relX-nx*along,relY-ny*along,relZ-nz*along);
      let nearestCoreDistance=Infinity;
      for(const segment of segmentData)if(segment.isCore&&!segment.isArmInfluence){
        const dx=px-segment.ax,dy=py-segment.ay,dz=pz-segment.az;
        const t=segment.lengthSq>1e-12?THREE.MathUtils.clamp((dx*segment.abx+dy*segment.aby+dz*segment.abz)/segment.lengthSq,0,1):0;
        nearestCoreDistance=Math.min(nearestCoreDistance,Math.hypot(px-(segment.ax+segment.abx*t),py-(segment.ay+segment.aby*t),pz-(segment.az+segment.abz*t)));
      }
      const jointRadius=Math.max(modelExtent.y*0.08,modelExtent.x*0.045);
      if(radial>jointRadius||Math.abs(along)>jointRadius*1.8
        ||nearestCoreDistance+modelExtent.y*0.02<radial)continue;
      const transition=Math.max(modelExtent.y*0.025,axisLength*0.045);
      const hingeT=THREE.MathUtils.clamp((along+transition)/(2*transition),0,1);
      const distalFactor=hingeT*hingeT*(3-2*hingeT);
      const upperLegIndex=indexByName.get(upperLeg.name),kneeIndex=indexByName.get(knee.name);
      const thigh=dense[offset+upperLegIndex],calf=dense[offset+kneeIndex];
      const edgeT=THREE.MathUtils.clamp((radial/jointRadius-0.65)/0.35,0,1);
      const axialT=THREE.MathUtils.clamp((Math.abs(along)/jointRadius-1.2)/0.6,0,1);
      const strength=(1-edgeT*edgeT*(3-2*edgeT))*(1-axialT*axialT*(3-2*axialT));
      dense[offset+upperLegIndex]=thigh*(1-strength)+(thigh+calf)*(1-distalFactor)*strength;
      dense[offset+kneeIndex]=calf*(1-strength)+(thigh+calf)*distalFactor*strength;
      normalizeWeights(dense,offset,boneCount);
    }
  }
  const assigned=protectedVertices.get(entry);
  if(assigned?.size){
    const expanded=new Map(assigned);
    for(const group of groups){
      const chosen=group.map(vertex=>expanded.get(vertex)).find(Boolean);
      if(chosen)for(const vertex of group)if(!expanded.has(vertex))expanded.set(vertex,chosen);
    }
    for(const [vertex,assignment] of expanded){
      const boneIndex=indexByName.get(assignment.boneName);
      if(boneIndex==null)throw new Error(`割り当て先のボーンが見つかりません: ${assignment.boneName}`);
      const strength=THREE.MathUtils.clamp(assignment.strength,0,1),offset=vertex*boneCount;
      for(let b=0;b<boneCount;b++)dense[offset+b]*=(1-strength);
      dense[offset+boneIndex]+=strength;
      normalizeWeights(dense,offset,boneCount);
    }
  }
  const skinIndex=new Uint16Array(count*4),skinWeight=new Float32Array(count*4);
  for(let v=0;v<count;v++){
    const offset=v*boneCount,candidates=[];
    for(let b=0;b<boneCount;b++)if(dense[offset+b]>1e-6)candidates.push([b,dense[offset+b]]);
    candidates.sort((a,b)=>b[1]-a[1]);
    const top=candidates.slice(0,4);let sum=top.reduce((total,item)=>total+item[1],0);
    if(sum<=1e-8){top.push([0,1]);sum=1;}
    for(let slot=0;slot<4;slot++){
      const item=top[slot]||[0,0];skinIndex[v*4+slot]=item[0];skinWeight[v*4+slot]=item[1]/sum;
    }
  }
  geometry.setAttribute('skinIndex',new THREE.Uint16BufferAttribute(skinIndex,4));
  geometry.setAttribute('skinWeight',new THREE.Float32BufferAttribute(skinWeight,4));
  geometry.computeBoundingBox();geometry.computeBoundingSphere();
  return {geometry,armSurfaceComponentCount,footRegionVertexCount};
}

function unifyAdjacentMeshSeamWeights(entries,boneCount,rootSize){
  const protectedVertices=getProtectedVertices();
  if(entries.every(entry=>!entry.generated||entry.useMmdReference))return 0;
  const tolerance=Math.max(rootSize*1e-4,1e-5),toleranceSq=tolerance*tolerance;
  const refs=[];
  for(let entryIndex=0;entryIndex<entries.length;entryIndex++){
    const entry=entries[entryIndex];if(!entry.generated||entry.useMmdReference)continue;
    for(let vertex=0;vertex<entry.rootPositions.length/3;vertex++)refs.push({entryIndex,vertex});
  }
  const parent=new Int32Array(refs.length);for(let i=0;i<parent.length;i++)parent[i]=i;
  const root=i=>{while(parent[i]!==i){parent[i]=parent[parent[i]];i=parent[i];}return i;};
  const join=(a,b)=>{const ra=root(a),rb=root(b);if(ra!==rb)parent[Math.max(ra,rb)]=Math.min(ra,rb);};
  const cells=new Map(),key=(x,y,z)=>`${x},${y},${z}`;
  for(let refIndex=0;refIndex<refs.length;refIndex++){
    const ref=refs[refIndex],entry=entries[ref.entryIndex],positions=entry.rootPositions,offset=ref.vertex*3;
    const px=positions[offset],py=positions[offset+1],pz=positions[offset+2];
    const cx=Math.floor(px/tolerance),cy=Math.floor(py/tolerance),cz=Math.floor(pz/tolerance);
    for(let x=-1;x<=1;x++)for(let y=-1;y<=1;y++)for(let z=-1;z<=1;z++){
      const candidates=cells.get(key(cx+x,cy+y,cz+z));if(!candidates)continue;
      for(const otherIndex of candidates){
        const other=refs[otherIndex];if(other.entryIndex===ref.entryIndex)continue;
        const otherPositions=entries[other.entryIndex].rootPositions,otherOffset=other.vertex*3;
        const dx=px-otherPositions[otherOffset],dy=py-otherPositions[otherOffset+1],dz=pz-otherPositions[otherOffset+2];
        if(dx*dx+dy*dy+dz*dz>toleranceSq)continue;
        const normalsA=entry.rootNormals,normalsB=entries[other.entryIndex].rootNormals;
        if(normalsA&&normalsB){
          const normalOffset=ref.vertex*3,otherNormalOffset=other.vertex*3;
          const alignment=normalsA[normalOffset]*normalsB[otherNormalOffset]
            +normalsA[normalOffset+1]*normalsB[otherNormalOffset+1]
            +normalsA[normalOffset+2]*normalsB[otherNormalOffset+2];
          if(alignment<0.15)continue;
        }
        join(refIndex,otherIndex);
      }
    }
    const cell=key(cx,cy,cz);if(!cells.has(cell))cells.set(cell,[]);cells.get(cell).push(refIndex);
  }
  const groups=new Map();
  for(let i=0;i<refs.length;i++){const r=root(i);if(!groups.has(r))groups.set(r,[]);groups.get(r).push(refs[i]);}
  let seamCount=0;
  for(const group of groups.values()){
    if(group.length<2)continue;
    const sums=new Float64Array(boneCount);let rigidBone=-1,rigidStrength=0;
    for(const ref of group){
      const entry=entries[ref.entryIndex],index=entry.generated.geometry.getAttribute('skinIndex'),weight=entry.generated.geometry.getAttribute('skinWeight');
      const assignment=protectedVertices.get(entry)?.get(ref.vertex),assignedBone=assignment?BONE_DEFS.findIndex(bone=>bone.name===assignment.boneName):-1;
      if(assignment&&assignment.strength>=0.999&&assignedBone>=0&&assignment.strength>rigidStrength){rigidBone=assignedBone;rigidStrength=assignment.strength;}
      for(let slot=0;slot<4;slot++)sums[index.array[ref.vertex*4+slot]]+=weight.array[ref.vertex*4+slot]/group.length;
    }
    let values;
    if(rigidBone>=0){values=[[rigidBone,1]];}
    else{
      values=Array.from(sums, (value,bone)=>[bone,value]).filter(item=>item[1]>1e-7).sort((a,b)=>b[1]-a[1]).slice(0,4);
      let sum=values.reduce((total,item)=>total+item[1],0);
      if(sum<=1e-8){values=[[0,1]];sum=1;}
      for(const item of values)item[1]/=sum;
    }
    for(const ref of group){
      const geometry=entries[ref.entryIndex].generated.geometry,index=geometry.getAttribute('skinIndex'),weight=geometry.getAttribute('skinWeight');
      for(let slot=0;slot<4;slot++){
        const item=values[slot]||[0,0];index.array[ref.vertex*4+slot]=item[0];weight.array[ref.vertex*4+slot]=item[1];
      }
      index.needsUpdate=true;weight.needsUpdate=true;
    }
    seamCount++;
  }
  // Final ownership pass after seam averaging. Seam welding can reintroduce
  // arm weights into nearby head, torso, or skirt vertices, so sanitize the
  // exported attributes using the same body-relative bone-distance test.
  const bounds=modelLocalBounds(),extent=bounds.getSize(new THREE.Vector3()),center=bounds.getCenter(new THREE.Vector3()),height=Math.max(extent.y,1e-6);
  const indexByName=new Map(BONE_DEFS.map((bone,index)=>[bone.name,index]));
  const armIndices=new Set(BONE_DEFS.map((bone,index)=>/^(Left|Right)(Shoulder|UpperArm|Elbow|Wrist)$/.test(bone.name)?index:-1).filter(index=>index>=0));
  const torsoInfluenceIndices=new Set(['hip','supine','chest','neck'].map(name=>indexByName.get(name)).filter(index=>index!=null));
  const legInfluenceIndices=new Set(BONE_DEFS.map((bone,index)=>/^(Left|Right)(UpperLeg|Knee|Ankle)$/.test(bone.name)?index:-1).filter(index=>index>=0));
  const armRoleByIndex=new Map(BONE_DEFS.map((bone,index)=>{
    const match=/^(Left|Right)(Shoulder|UpperArm|Elbow|Wrist)$/.exec(bone.name);
    return match?[index,match[2]]:null;
  }).filter(Boolean));
  const links=BONE_DEFS.filter(bone=>bone.parent&&indexByName.has(bone.parent)).map(bone=>({name:bone.name,a:BONE_DEFS[indexByName.get(bone.parent)].position,b:bone.position}));
  const armLinks=links.filter(link=>/^(Left|Right)(Shoulder|UpperArm|Elbow|Wrist)$/.test(link.name));
  // For torso ownership, compare against the movable arm chain after the
  // shoulder joint. The chest-to-shoulder bridge crosses the side torso and
  // must not make flank vertices look arm-owned.
  const armBodyLinks=armLinks.filter(link=>!/Shoulder$/.test(link.name));
  const armBodyLinksBySide=new Map(['Left','Right'].map(side=>[side,armBodyLinks.filter(link=>link.name.startsWith(side))]));
  const coreLinks=links.filter(link=>['supine','chest','neck'].includes(link.name));
  const legLinks=links.filter(link=>/^(Left|Right)(UpperLeg|Knee|Ankle)$/.test(link.name));
  const legLinksBySide=new Map(['Left','Right'].map(side=>[side,legLinks.filter(link=>link.name.startsWith(side))]));
  const headBone=BONE_DEFS.find(bone=>bone.name==='head'),hipY=BONE_DEFS.find(bone=>bone.name==='hip')?.position?.y??bounds.min.y+height*0.46;
  const chestY=BONE_DEFS.find(bone=>bone.name==='chest')?.position?.y??bounds.min.y+height*0.74;
  const flankCoreIndices=new Set(['hip','supine','chest'].map(name=>indexByName.get(name)).filter(index=>index!=null));
  const shoulderSupportBySide=new Map();
  for(const sideName of ['Left','Right']){
    const shoulderIndex=indexByName.get(`${sideName}Shoulder`),upperArmIndex=indexByName.get(`${sideName}UpperArm`);
    if(shoulderIndex!=null&&upperArmIndex!=null)shoulderSupportBySide.set(sideName,new Set([shoulderIndex,upperArmIndex]));
  }
  const shoulderLateral=BONE_DEFS
    .filter(bone=>/^(Left|Right)Shoulder$/.test(bone.name)&&bone.position)
    .map(bone=>Math.abs(bone.position.x-center.x));
  const shoulderHalfWidth=shoulderLateral.length
    ?Math.min(...shoulderLateral)
    :Math.max(height*0.13,extent.x*0.11);
  // Use the placed shoulder span as a rough body-width guide. The previous
  // narrow center strip missed the actual side abdomen on broad or stylized
  // models, allowing arm and leg weights to survive there.
  const flankHalfWidth=Math.min(extent.x*0.31,Math.max(height*0.11,shoulderHalfWidth*0.82));
  const closestFlankCore=(x,y,z)=>{
    let nearest=indexByName.get('supine')??indexByName.get('hip')??0,best=Infinity;
    for(const index of flankCoreIndices){
      const bone=BONE_DEFS[index].position,distance=(x-bone.x)**2+(y-bone.y)**2+(z-bone.z)**2;
      if(distance<best){best=distance;nearest=index;}
    }
    return nearest;
  };
  const distanceToLinks=(x,y,z,list)=>{
    let best=Infinity;
    for(const link of list){
      const dx=link.b.x-link.a.x,dy=link.b.y-link.a.y,dz=link.b.z-link.a.z,lengthSq=dx*dx+dy*dy+dz*dz;
      const t=lengthSq>1e-12?THREE.MathUtils.clamp(((x-link.a.x)*dx+(y-link.a.y)*dy+(z-link.a.z)*dz)/lengthSq,0,1):0;
      best=Math.min(best,Math.hypot(x-(link.a.x+dx*t),y-(link.a.y+dy*t),z-(link.a.z+dz*t)));
    }
    return best;
  };
  const closestBoneLink=(x,y,z,list)=>{
    let best=Infinity,name=null;
    for(const link of list){
      const dx=link.b.x-link.a.x,dy=link.b.y-link.a.y,dz=link.b.z-link.a.z,lengthSq=dx*dx+dy*dy+dz*dz;
      const t=lengthSq>1e-12?THREE.MathUtils.clamp(((x-link.a.x)*dx+(y-link.a.y)*dy+(z-link.a.z)*dz)/lengthSq,0,1):0;
      const distance=Math.hypot(x-(link.a.x+dx*t),y-(link.a.y+dy*t),z-(link.a.z+dz*t));
      if(distance<best){best=distance;name=link.name;}
    }
    return {distance:best,name};
  };
  const smoothRange=(value,low,high)=>{
    const t=THREE.MathUtils.clamp((value-low)/(high-low),0,1);
    return t*t*(3-2*t);
  };
  // Merge duplicate indices before retaining the strongest four influences.
  // Replacing a slot's bone must also discard that slot's previous weight.
  const readInfluences=(index,weight,offset)=>{
    const values=new Map();
    for(let slot=0;slot<4;slot++){
      const bone=index.array[offset+slot],value=weight.array[offset+slot];
      if(value>1e-8)values.set(bone,(values.get(bone)||0)+value);
    }
    return values;
  };
  const writeInfluences=(index,weight,offset,values)=>{
    const top=[...values].filter(([,value])=>value>1e-8).sort((a,b)=>b[1]-a[1]).slice(0,4);
    const sum=top.reduce((total,item)=>total+item[1],0);
    if(sum<=1e-8)return;
    for(let slot=0;slot<4;slot++){
      const item=top[slot]||[0,0];
      index.array[offset+slot]=item[0];weight.array[offset+slot]=item[1]/sum;
    }
  };
  const shoulderWeightInfo=new Map();
  for(const side of ['Left','Right']){
    const shoulderIndex=indexByName.get(`${side}Shoulder`),upperArmIndex=indexByName.get(`${side}UpperArm`),chestIndex=indexByName.get('chest');
    const shoulder=BONE_DEFS[shoulderIndex];
    if(shoulderIndex!=null&&upperArmIndex!=null&&shoulder?.position)shoulderWeightInfo.set(shoulderIndex,{side,position:shoulder.position,upperArmIndex,chestIndex});
  }
  const closestArmSide=(x,y,z)=>{
    let left=Infinity,right=Infinity;
    for(const link of armBodyLinks){
      const dx=link.b.x-link.a.x,dy=link.b.y-link.a.y,dz=link.b.z-link.a.z,lengthSq=dx*dx+dy*dy+dz*dz;
      const t=lengthSq>1e-12?THREE.MathUtils.clamp(((x-link.a.x)*dx+(y-link.a.y)*dy+(z-link.a.z)*dz)/lengthSq,0,1):0;
      const distance=Math.hypot(x-(link.a.x+dx*t),y-(link.a.y+dy*t),z-(link.a.z+dz*t));
      if(link.name.startsWith('Left'))left=Math.min(left,distance);else right=Math.min(right,distance);
    }
    if(left+height*0.01<right)return {side:'Left',distance:left};
    if(right+height*0.01<left)return {side:'Right',distance:right};
    const leftShoulder=BONE_DEFS[indexByName.get('LeftShoulder')]?.position;
    const rightShoulder=BONE_DEFS[indexByName.get('RightShoulder')]?.position;
    if(leftShoulder&&rightShoulder){
      const span=leftShoulder.x-rightShoulder.x,midX=(leftShoulder.x+rightShoulder.x)*0.5;
      const lateral=(x-midX)*Math.sign(span),deadZone=Math.max(height*0.018,extent.x*0.02);
      if(Math.abs(lateral)>deadZone)return {side:lateral>0?'Left':'Right',distance:Math.min(left,right)};
    }
    return {side:null,distance:Math.min(left,right)};
  };
  for(const entry of entries){
    if(!entry.generated||entry.useMmdReference)continue;
    const geometry=entry.generated.geometry,index=geometry.getAttribute('skinIndex'),weight=geometry.getAttribute('skinWeight'),positions=entry.rootPositions;
    for(let vertex=0;vertex<positions.length/3;vertex++){
      if(protectedVertices.get(entry)?.has(vertex))continue;
      const x=positions[vertex*3],y=positions[vertex*3+1],z=positions[vertex*3+2];
      let hasArmInfluence=false;
      for(let slot=0;slot<4;slot++)if(armIndices.has(index.array[vertex*4+slot])&&weight.array[vertex*4+slot]>1e-7){hasArmInfluence=true;break;}
      let armSideInfo=null,armOwner=null;
      if(hasArmInfluence){
        armSideInfo=closestArmSide(x,y,z);
        const coreDistanceForSide=distanceToLinks(x,y,z,coreLinks);
        const leftShoulder=BONE_DEFS[indexByName.get('LeftShoulder')]?.position;
        const rightShoulder=BONE_DEFS[indexByName.get('RightShoulder')]?.position;
        const shoulderSpan=(leftShoulder?.x??0)-(rightShoulder?.x??0);
        const shoulderMidX=((leftShoulder?.x??center.x)+(rightShoulder?.x??center.x))*0.5;
        const flankLateral=Math.abs((x-shoulderMidX)*Math.sign(shoulderSpan));
        const axillaBand=y>=chestY-height*0.17&&y<=chestY+height*0.08
          &&flankLateral>=Math.max(extent.x*0.025,shoulderHalfWidth*0.42);
        const torsoOwnsAxilla=axillaBand&&armSideInfo.distance>coreDistanceForSide+height*0.012;
        if(armSideInfo.side&&armSideInfo.distance<=Math.max(height*0.15,rootSize*0.18)
          &&armSideInfo.distance<=coreDistanceForSide-height*0.015&&!torsoOwnsAxilla)armOwner=armSideInfo.side;
        if(torsoOwnsAxilla){
          const chestIndex=indexByName.get('chest');
          if(chestIndex!=null)for(let slot=0;slot<4;slot++){
            const at=vertex*4+slot;
            if(armIndices.has(index.array[at]))index.array[at]=chestIndex;
          }
        }
      }
      if(armOwner){
        for(let slot=0;slot<4;slot++){
          const at=vertex*4+slot,boneIndex=index.array[at],role=armRoleByIndex.get(boneIndex);
          if(!role||!armIndices.has(boneIndex)||BONE_DEFS[boneIndex].name.startsWith(armOwner))continue;
          const targetIndex=indexByName.get(`${armOwner}${role}`);
          if(targetIndex!=null)index.array[at]=targetIndex;
        }
      }
      let hasTorsoInfluence=false;
      for(let slot=0;slot<4;slot++)if(torsoInfluenceIndices.has(index.array[vertex*4+slot])&&weight.array[vertex*4+slot]>1e-7){hasTorsoInfluence=true;break;}
      if(hasTorsoInfluence){
        const localCoreDistance=distanceToLinks(x,y,z,coreLinks),nearestLeg=closestBoneLink(x,y,z,legLinks);
        const nearestArm=closestBoneLink(x,y,z,armBodyLinks);
        const headDistance=headBone?Math.hypot(x-headBone.position.x,y-headBone.position.y,z-headBone.position.z):Infinity;
        let targetName=null;
        if(headBone&&headDistance<=Math.max(height*0.15,rootSize*0.10)
          &&headDistance+height*0.015<Math.min(localCoreDistance,nearestLeg.distance,nearestArm.distance))targetName='head';
        else if(nearestArm.name&&nearestArm.distance<=localCoreDistance-height*0.012
          &&nearestArm.distance<=nearestLeg.distance)targetName=nearestArm.name;
        else if(y<hipY+height*0.10&&nearestLeg.name&&nearestLeg.distance<=localCoreDistance-height*0.015
          &&nearestLeg.distance<=nearestArm.distance)targetName=nearestLeg.name;
        const targetIndex=targetName?indexByName.get(targetName):null;
        if(targetIndex!=null)for(let slot=0;slot<4;slot++){
          const at=vertex*4+slot;
          if(torsoInfluenceIndices.has(index.array[at]))index.array[at]=targetIndex;
        }
      }
      for(let slot=0;slot<4;slot++){
        const at=vertex*4+slot,info=shoulderWeightInfo.get(index.array[at]);
        if(!info||weight.array[at]<=1e-7)continue;
        const dx=x-info.position.x,dy=y-info.position.y,dz=z-info.position.z;
        const socketRadius=Math.max(height*0.032,rootSize*0.05);
        const lateral=(x-center.x)*Math.sign(info.position.x-center.x);
        const socketLateral=Math.max(extent.x*0.028,Math.abs(info.position.x-center.x)*0.74);
        if(dx*dx+dy*dy+dz*dz<=socketRadius*socketRadius&&lateral>=socketLateral)continue;
        const ownArmDistance=distanceToLinks(x,y,z,armBodyLinksBySide.get(info.side));
        const localCoreDistance=distanceToLinks(x,y,z,coreLinks),armCoreMargin=-height*0.018;
        const owner=armSideInfo.side&&armSideInfo.distance<=Math.max(height*0.13,rootSize*0.20)
          &&armSideInfo.distance<=localCoreDistance+armCoreMargin?armSideInfo.side:null;
        if(owner){
          const targetIndex=indexByName.get(`${owner}UpperArm`);
          if(targetIndex!=null)index.array[at]=targetIndex;
        }else if(ownArmDistance<=Math.max(height*0.065,rootSize*0.10)
          &&ownArmDistance<=localCoreDistance+armCoreMargin&&info.upperArmIndex!=null){
          index.array[at]=info.upperArmIndex;
        }else if(info.chestIndex!=null){
          index.array[at]=info.chestIndex;
        }
      }
      let shoulderSide=null,shoulderDistance=Infinity;
      for(const sideName of ['Left','Right']){
        const shoulder=BONE_DEFS[indexByName.get(`${sideName}Shoulder`)];
        if(!shoulder?.position)continue;
        const distance=Math.hypot(x-shoulder.position.x,y-shoulder.position.y,z-shoulder.position.z);
        if(distance<shoulderDistance){shoulderDistance=distance;shoulderSide=sideName;}
      }
      const shoulderRootZone=shoulderSide!=null
        &&shoulderDistance<=Math.max(height*0.085,rootSize*0.10);
      // After diffusion and seam averaging, keep the side of the abdomen on
      // the waist/spine/chest chain. Nearby arm and leg chains were otherwise
      // able to leak into flank vertices through coincident garment seams.
      const flankTorso=y>=hipY-height*0.06&&y<=chestY-height*0.025
        &&Math.abs(x-center.x)<=flankHalfWidth&&!shoulderRootZone;
      if(flankTorso){
        let sum=0;
        for(let slot=0;slot<4;slot++){
          const at=vertex*4+slot;
          if(!flankCoreIndices.has(index.array[at]))weight.array[at]=0;
          sum+=weight.array[at];
        }
        if(sum<=1e-8){
          const fallback=closestFlankCore(x,y,z);
          for(let slot=0;slot<4;slot++){index.array[vertex*4+slot]=slot===0?fallback:0;weight.array[vertex*4+slot]=slot===0?1:0;}
        }else for(let slot=0;slot<4;slot++)weight.array[vertex*4+slot]/=sum;
        continue;
      }
      const armDistance=distanceToLinks(x,y,z,armBodyLinks),coreDistance=distanceToLinks(x,y,z,coreLinks),legDistance=distanceToLinks(x,y,z,legLinks);
      const headDistance=headBone?Math.hypot(x-headBone.position.x,y-headBone.position.y,z-headBone.position.z):Infinity;
      const headZone=headDistance<=Math.max(height*0.16,rootSize*0.10)
        &&headDistance<=armDistance+height*0.025
        &&!shoulderRootZone;
      const torsoOwns=!shoulderRootZone&&coreDistance+height*0.025<armDistance;
      const legOwns=y<hipY+height*0.07&&legDistance+height*0.045<armDistance;
      if(!headZone&&!torsoOwns&&!legOwns)continue;
      let sum=0;
      for(let slot=0;slot<4;slot++){
        const at=vertex*4+slot;
        const boneIndex=index.array[at];
        const preserveShoulder=shoulderRootZone&&shoulderSupportBySide.get(shoulderSide)?.has(boneIndex);
        if(armIndices.has(boneIndex)&&!preserveShoulder)weight.array[at]=0;
        sum+=weight.array[at];
      }
      if(sum<=1e-8){
        const fallback=headZone?indexByName.get('head'):legOwns?indexByName.get('hip'):indexByName.get('chest');
        for(let slot=0;slot<4;slot++){index.array[vertex*4+slot]=slot===0?fallback:0;weight.array[vertex*4+slot]=slot===0?1:0;}
      }else for(let slot=0;slot<4;slot++)weight.array[vertex*4+slot]/=sum;
    }
    // Reapply the two corrective regions after all seam and ownership passes.
    // Earlier cleanup can otherwise erase shoulder support or reintroduce leg
    // influence on coat tails through welded seam averages.
    for(let vertex=0;vertex<positions.length/3;vertex++){
      if(protectedVertices.get(entry)?.has(vertex))continue;
      const x=positions[vertex*3],y=positions[vertex*3+1],z=positions[vertex*3+2],offset=vertex*4;
      // Fade leg influence into the pelvis over a transition band. A hard
      // distance cutoff can put opposite transforms on adjacent vertices.
      if(y<hipY+height*0.06&&y>bounds.min.y+height*0.02){
        const values=readInfluences(index,weight,offset),hipIndex=indexByName.get('hip');
        const coreDistance=distanceToLinks(x,y,z,coreLinks);
        const heightFade=(1-smoothRange(y,hipY-height*0.06,hipY+height*0.06))
          *smoothRange(y,bounds.min.y+height*0.02,bounds.min.y+height*0.10);
        let transferred=0;
        for(const legSide of ['Left','Right']){
          const distance=distanceToLinks(x,y,z,legLinksBySide.get(legSide));
          const far=smoothRange(distance,Math.max(height*0.065,extent.x*0.06),Math.max(height*0.13,extent.x*0.12));
          const coreWins=smoothRange(distance-coreDistance,-height*0.035,height*0.015);
          const remove=Math.max(far,coreWins)*heightFade;
          for(const [bone,value] of values){
            if(!legInfluenceIndices.has(bone)||!BONE_DEFS[bone].name.startsWith(legSide))continue;
            const amount=value*remove;values.set(bone,value-amount);transferred+=amount;
          }
        }
        if(transferred>1e-8&&hipIndex!=null){
          values.set(hipIndex,(values.get(hipIndex)||0)+transferred);
          writeInfluences(index,weight,offset,values);
        }
      }
      // A shoulder joint may rotate the arm chain, but it must not pull
      // vertices on the torso side of the shoulder socket.
      for(const shoulderSide of ['Left','Right']){
        const shoulderIndex=indexByName.get(`${shoulderSide}Shoulder`),upperArm=BONE_DEFS[indexByName.get(`${shoulderSide}UpperArm`)];
        const shoulder=BONE_DEFS[shoulderIndex];
        if(shoulderIndex==null||!shoulder?.position||!upperArm?.position)continue;
        const axisX=upperArm.position.x-shoulder.position.x,axisY=upperArm.position.y-shoulder.position.y,axisZ=upperArm.position.z-shoulder.position.z;
        const axisLength=Math.hypot(axisX,axisY,axisZ);
        if(axisLength<1e-8)continue;
        const relX=x-shoulder.position.x,relY=y-shoulder.position.y,relZ=z-shoulder.position.z;
        const along=(relX*axisX+relY*axisY+relZ*axisZ)/axisLength;
        const removeStrength=1-smoothRange(along,-axisLength*0.28,axisLength*0.08);
        if(removeStrength<=0)continue;
        let removed=0,replaceSlot=-1;
        for(let slot=0;slot<4;slot++)if(index.array[offset+slot]===shoulderIndex){
          const amount=weight.array[offset+slot]*removeStrength;
          removed+=amount;weight.array[offset+slot]-=amount;replaceSlot=slot;
        }
        if(removed>0){
          const chestIndex=indexByName.get('chest'),values=readInfluences(index,weight,offset);
          if(chestIndex!=null)values.set(chestIndex,(values.get(chestIndex)||0)+removed);
          writeInfluences(index,weight,offset,values);
        }
      }
      const leftShoulder=BONE_DEFS[indexByName.get('LeftShoulder')],rightShoulder=BONE_DEFS[indexByName.get('RightShoulder')];
      const leftShoulderDistance=leftShoulder?.position?Math.hypot(x-leftShoulder.position.x,y-leftShoulder.position.y,z-leftShoulder.position.z):Infinity;
      const rightShoulderDistance=rightShoulder?.position?Math.hypot(x-rightShoulder.position.x,y-rightShoulder.position.y,z-rightShoulder.position.z):Infinity;
      const side=leftShoulderDistance<=rightShoulderDistance?'Left':'Right';
      const shoulder=BONE_DEFS[indexByName.get(`${side}Shoulder`)],upperArm=BONE_DEFS[indexByName.get(`${side}UpperArm`)];
      if(!shoulder?.position||!upperArm?.position)continue;
      const shoulderLateral=Math.abs(shoulder.position.x-center.x);
      const lateralFade=smoothRange(Math.abs(x-center.x),shoulderLateral*0.68,shoulderLateral*0.95);
      if(lateralFade<=0)continue;
      const axisX=upperArm.position.x-shoulder.position.x,axisY=upperArm.position.y-shoulder.position.y,axisZ=upperArm.position.z-shoulder.position.z;
      const axisLengthSq=axisX*axisX+axisY*axisY+axisZ*axisZ,axisLength=Math.sqrt(axisLengthSq);
      if(axisLength<1e-8)continue;
      const relX=x-shoulder.position.x,relY=y-shoulder.position.y,relZ=z-shoulder.position.z;
      const along=(relX*axisX+relY*axisY+relZ*axisZ)/axisLength;
      const axialFade=smoothRange(along,-axisLength*0.08,axisLength*0.20)
        *(1-smoothRange(along,axisLength*0.9,axisLength*1.35));
      if(axialFade<=0)continue;
      const shoulderDistance=Math.hypot(relX-axisX*along/axisLength,relY-axisY*along/axisLength,relZ-axisZ*along/axisLength);
      const radius=Math.max(height*0.10,rootSize*0.08);
      if(shoulderDistance>=radius)continue;
      const falloff=THREE.MathUtils.clamp(1-shoulderDistance/radius,0,1);
      const outsideSocket=smoothRange((x-shoulder.position.x)*Math.sign(shoulder.position.x-center.x),-height*0.015,height*0.025);
      const blend=0.82*falloff*falloff*(3-2*falloff)*lateralFade*axialFade*outsideSocket,shoulderIndex=indexByName.get(shoulder.name),upperArmIndex=indexByName.get(upperArm.name);
      const values=readInfluences(index,weight,offset);
      for(const [bone,value] of values)values.set(bone,value*(1-blend));
      values.set(shoulderIndex,(values.get(shoulderIndex)||0)+blend*0.78);
      values.set(upperArmIndex,(values.get(upperArmIndex)||0)+blend*0.22);
      writeInfluences(index,weight,offset,values);
    }
    // Transfer a little chest weight to the shoulder immediately on the
    // arm side of its pivot. The radial and lateral fades keep the neck,
    // opposite shoulder and flank outside this correction.
    const chestIndex=indexByName.get('chest');
    if(chestIndex!=null)for(const side of ['Left','Right']){
      const shoulderIndex=indexByName.get(`${side}Shoulder`),upperIndex=indexByName.get(`${side}UpperArm`);
      const shoulder=BONE_DEFS[shoulderIndex],upper=BONE_DEFS[upperIndex];
      if(!shoulder?.position||!upper?.position)continue;
      const origin=shoulder.position,axis=upper.position.clone().sub(origin).normalize();
      if(axis.lengthSq()<1e-8)continue;
      const lateralSign=Math.sign(origin.x-center.x);
      for(let vertex=0;vertex<positions.length/3;vertex++){
        if(protectedVertices.get(entry)?.has(vertex))continue;
        const dx=positions[vertex*3]-origin.x,dy=positions[vertex*3+1]-origin.y,dz=positions[vertex*3+2]-origin.z;
        // The socket plane separates the torso from the arm on each side.
        const socketLateral=dx*lateralSign;
        const torsoFade=(1-smoothRange(socketLateral,-height*0.025,height*0.015))
          *(1-smoothRange(Math.hypot(dx,dy,dz),height*0.07,height*0.12));
        if(torsoFade>0){
          const offset=vertex*4,values=readInfluences(index,weight,offset);
          let moved=0;
          for(const bone of [shoulderIndex,upperIndex]){
            const value=values.get(bone)||0,amount=value*torsoFade;
            values.set(bone,value-amount);moved+=amount;
          }
          if(moved>0){values.set(chestIndex,(values.get(chestIndex)||0)+moved);writeInfluences(index,weight,offset,values);}
        }
        const along=dx*axis.x+dy*axis.y+dz*axis.z;
        if(along< -height*0.055||along>height*0.15)continue;
        const radial=Math.hypot(dx-axis.x*along,dy-axis.y*along,dz-axis.z*along);
        const lateral=(positions[vertex*3]-center.x)*lateralSign;
        const outsideSocket=smoothRange((positions[vertex*3]-origin.x)*lateralSign,-height*0.015,height*0.025);
        const strength=outsideSocket*smoothRange(along,-height*0.008,height*0.045)
          *(1-smoothRange(along,height*0.09,height*0.15))
          *(1-smoothRange(radial,height*0.045,height*0.09))
          *smoothRange(lateral,Math.abs(origin.x-center.x)*0.65,Math.abs(origin.x-center.x)*0.95);
        if(strength<=0)continue;
        const offset=vertex*4,values=readInfluences(index,weight,offset);
        // Use the same spatial blend for adjacent layers of the jacket.
        // Their original surface diffusion can differ at the lapel seam.
        const chest=values.get(chestIndex)||0,shoulderWeight=values.get(shoulderIndex)||0;
        const upperWeight=values.get(upperIndex)||0,mass=chest+shoulderWeight+upperWeight;
        if(mass<=1e-8)continue;
        const armShare=smoothRange(along,-height*0.008,height*0.045);
        const upperShare=smoothRange(along,height*0.045,height*0.10);
        values.set(chestIndex,chest*(1-strength)+mass*(1-armShare)*strength);
        values.set(shoulderIndex,shoulderWeight*(1-strength)+mass*armShare*(1-upperShare)*strength);
        values.set(upperIndex,upperWeight*(1-strength)+mass*armShare*upperShare*strength);
        writeInfluences(index,weight,offset,values);
      }
    }
    // Jacket tails belong to the torso component even when they lie against
    // a thigh. Apply after all distance-based corrections and seam averaging.
    const garment=entry.torsoGarmentVertices,hipIndex=indexByName.get('hip');
    if(garment&&hipIndex!=null)for(let vertex=0;vertex<garment.length;vertex++){
      if(!garment[vertex]||protectedVertices.get(entry)?.has(vertex))continue;
      const y=positions[vertex*3+1];
      const t=1-smoothRange(y,hipY,hipY+height*0.06);
      if(t<=0)continue;
      const offset=vertex*4,values=readInfluences(index,weight,offset);let removed=0;
      for(const [bone,value] of values){
        if(!legInfluenceIndices.has(bone))continue;
        const amount=value*t;values.set(bone,value-amount);removed+=amount;
      }
      if(removed>0){values.set(hipIndex,(values.get(hipIndex)||0)+removed);writeInfluences(index,weight,offset,values);}
    }
    // Rebuild the knee transition after seam averaging. Segment interpolation
    // otherwise gives the knee bone weight high up the thigh, and seam
    // averaging can restore weights from the opposite leg.
    const legSides=['Left','Right'].map(side=>({
      side,upper:indexByName.get(`${side}UpperLeg`),knee:indexByName.get(`${side}Knee`),
      ankle:indexByName.get(`${side}Ankle`),links:legLinksBySide.get(side)
    }));
    for(let vertex=0;vertex<positions.length/3;vertex++){
      if(garment?.[vertex]||protectedVertices.get(entry)?.has(vertex))continue;
      const x=positions[vertex*3],y=positions[vertex*3+1],z=positions[vertex*3+2];
      const heightStrength=1-smoothRange(y,hipY,hipY+height*0.06);
      if(heightStrength<=0)continue;
      const distances=legSides.map(leg=>distanceToLinks(x,y,z,leg.links));
      const owner=distances[0]<distances[1]?0:1,leg=legSides[owner];
      const other=legSides[1-owner],offset=vertex*4,values=readInfluences(index,weight,offset);
      const sideStrength=smoothRange(distances[1-owner]-distances[owner],height*0.01,height*0.04)*heightStrength;
      if(sideStrength>0){
        const ownMass=(values.get(leg.upper)||0)+(values.get(leg.knee)||0)+(values.get(leg.ankle)||0);
        const ownShare=smoothRange(ownMass,0.3,0.75);
        let moved=0;
        for(const bone of [other.upper,other.knee,other.ankle]){
          const value=values.get(bone)||0,amount=value*sideStrength;
          moved+=amount;values.set(bone,value-amount);
        }
        if(moved>0){
          values.set(leg.upper,(values.get(leg.upper)||0)+moved*ownShare);
          if(hipIndex!=null)values.set(hipIndex,(values.get(hipIndex)||0)+moved*(1-ownShare));
        }
      }
      const kneeStrength=(1-smoothRange(distances[owner],height*0.065,height*0.095))
        *smoothRange(distances[1-owner]-distances[owner],0,height*0.025)*heightStrength;
      if(kneeStrength<=0){
        writeInfluences(index,weight,offset,values);continue;
      }
      const knee=BONE_DEFS[leg.knee].position,upper=BONE_DEFS[leg.upper].position,ankle=BONE_DEFS[leg.ankle].position;
      const axis=knee.clone().sub(upper).normalize().add(ankle.clone().sub(knee).normalize()).normalize();
      const along=(x-knee.x)*axis.x+(y-knee.y)*axis.y+(z-knee.z)*axis.z;
      const t=smoothRange(along,-height*0.035,height*0.035);
      const mass=(values.get(leg.upper)||0)+(values.get(leg.knee)||0);
      if(mass<=1e-8){writeInfluences(index,weight,offset,values);continue;}
      values.set(leg.upper,(values.get(leg.upper)||0)*(1-kneeStrength)+mass*(1-t)*kneeStrength);
      values.set(leg.knee,(values.get(leg.knee)||0)*(1-kneeStrength)+mass*t*kneeStrength);
      writeInfluences(index,weight,offset,values);
    }
    // Start thigh motion at the hip socket. Interpolation along the
    // hip-to-socket link otherwise delays motion down the thigh or pulls the
    // pelvis sideways. Restrict this correction to the proximal thigh.
    if(hipIndex!=null){
      const thighs=legSides.map(leg=>{
        const origin=BONE_DEFS[leg.upper].position;
        const axis=BONE_DEFS[leg.knee].position.clone().sub(origin).normalize();
        return {...leg,origin,axis};
      });
      for(let vertex=0;vertex<positions.length/3;vertex++){
        if(garment?.[vertex]||protectedVertices.get(entry)?.has(vertex))continue;
        const x=positions[vertex*3],y=positions[vertex*3+1],z=positions[vertex*3+2];
        const coords=thighs.map(thigh=>{
          const dx=x-thigh.origin.x,dy=y-thigh.origin.y,dz=z-thigh.origin.z;
          const along=dx*thigh.axis.x+dy*thigh.axis.y+dz*thigh.axis.z;
          const radial=Math.hypot(dx-thigh.axis.x*along,dy-thigh.axis.y*along,dz-thigh.axis.z*along);
          return {along,radial};
        });
        const owner=coords[0].radial<coords[1].radial?0:1,leg=thighs[owner];
        const {along,radial}=coords[owner];
        const strength=smoothRange(along,-height*0.06,-height*0.02)
          *(1-smoothRange(along,height*0.06,height*0.10))
          *(1-smoothRange(radial,height*0.07,height*0.12))
          *smoothRange(coords[1-owner].radial-radial,0,height*0.025);
        if(strength<=0)continue;
        const offset=vertex*4,values=readInfluences(index,weight,offset);
        const hip=values.get(hipIndex)||0,upper=values.get(leg.upper)||0,mass=hip+upper;
        if(mass<=1e-8)continue;
        const thighWeight=mass*smoothRange(along,-height*0.01,height*0.045);
        values.set(hipIndex,hip*(1-strength)+(mass-thighWeight)*strength);
        values.set(leg.upper,upper*(1-strength)+thighWeight*strength);
        writeInfluences(index,weight,offset,values);
      }
    }
    // Use one continuous field across the sleeve and jacket at the axilla.
    // Independent nearest-bone decisions on either side of the armhole can
    // otherwise pull the corners of a jacket triangle in different directions.
    const chest=indexByName.get('chest'),spine=indexByName.get('supine');
    if(chest!=null)for(const side of ['Left','Right']){
      const shoulderIndex=indexByName.get(`${side}Shoulder`),upperIndex=indexByName.get(`${side}UpperArm`);
      const shoulder=BONE_DEFS[shoulderIndex]?.position,upper=BONE_DEFS[upperIndex]?.position;
      if(!shoulder||!upper)continue;
      const sign=Math.sign(shoulder.x-center.x),width=Math.abs(shoulder.x-center.x);
      const axis=upper.clone().sub(shoulder),length=axis.length();
      if(!sign||width<1e-8||length<1e-8)continue;
      axis.divideScalar(length);
      for(let vertex=0;vertex<positions.length/3;vertex++){
        if(protectedVertices.get(entry)?.has(vertex))continue;
        const x=positions[vertex*3],y=positions[vertex*3+1],z=positions[vertex*3+2];
        const lateral=(x-center.x)*sign,dy=y-shoulder.y,dz=z-shoulder.z;
        if(lateral<=0)continue;
        const region=smoothRange(lateral,width*0.53,width*0.78)
          *smoothRange(dy,-height*0.16,-height*0.075)
          *(1-smoothRange(dy,height*0.065,height*0.12))
          *(1-smoothRange(Math.abs(dz),height*0.12,height*0.20));
        if(region<=0)continue;
        const along=(x-shoulder.x)*axis.x+dy*axis.y+dz*axis.z;
        // Fade out before the elbow so existing forearm weights remain intact.
        const strength=region*(1-smoothRange(along,length*0.70,length*1.25));
        if(strength<=0)continue;
        const offset=vertex*4,values=readInfluences(index,weight,offset);
        const core=(values.get(chest)||0)+(spine!=null?(values.get(spine)||0):0);
        const shoulderWeight=values.get(shoulderIndex)||0,upperWeight=values.get(upperIndex)||0;
        const mass=core+shoulderWeight+upperWeight;
        if(mass<=1e-8)continue;
        const lateralShare=smoothRange(lateral,width*0.66,width*1.15);
        const upperShare=smoothRange(along,length*0.25,length*1.05);
        const armTarget=mass*lateralShare;
        const nextArm=(shoulderWeight+upperWeight)*(1-strength)+armTarget*strength;
        const nextCore=mass-nextArm;
        if(core>1e-8){
          values.set(chest,(values.get(chest)||0)*nextCore/core);
          if(spine!=null)values.set(spine,(values.get(spine)||0)*nextCore/core);
        }else values.set(chest,nextCore);
        values.set(shoulderIndex,shoulderWeight*(1-strength)+armTarget*(1-upperShare)*strength);
        values.set(upperIndex,upperWeight*(1-strength)+armTarget*upperShare*strength);
        writeInfluences(index,weight,offset,values);
      }
    }
    entry.finalSurfaceGraph=null;
    // Split vertices at UV and normal seams can occupy exactly the same
    // position while having different surface neighbors. Match their final
    // skin weights so a bend cannot pull the seam into long spikes.
    const coincident=coincidentVertexGroups(positions,rootSize*0.1);
    for(const group of coincident){
      if(group.some(vertex=>protectedVertices.get(entry)?.has(vertex)))continue;
      const average=new Map();
      for(const vertex of group){
        for(const [bone,value] of readInfluences(index,weight,vertex*4)){
          average.set(bone,(average.get(bone)||0)+value/group.length);
        }
      }
      for(const vertex of group)writeInfluences(index,weight,vertex*4,average);
    }
    index.needsUpdate=true;weight.needsUpdate=true;
  }
  // The ownership corrections above can separate vertices from different
  // meshes again. Synchronize the final weights at shared seam positions.
  for(const group of groups.values()){
    if(group.length<2||group.some(ref=>protectedVertices.get(entries[ref.entryIndex])?.has(ref.vertex)))continue;
    const average=new Map();
    for(const ref of group){
      const geometry=entries[ref.entryIndex].generated.geometry;
      for(const [bone,value] of readInfluences(geometry.getAttribute('skinIndex'),geometry.getAttribute('skinWeight'),ref.vertex*4)){
        average.set(bone,(average.get(bone)||0)+value/group.length);
      }
    }
    for(const ref of group){
      const geometry=entries[ref.entryIndex].generated.geometry;
      const index=geometry.getAttribute('skinIndex'),weight=geometry.getAttribute('skinWeight');
      writeInfluences(index,weight,ref.vertex*4,average);
      index.needsUpdate=true;weight.needsUpdate=true;
    }
  }
  return seamCount;
}
  return {generateMeshWeights,unifyAdjacentMeshSeamWeights};
}
