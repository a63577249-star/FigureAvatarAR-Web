import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { USDZExporter } from 'three/addons/exporters/USDZExporter.js';
import { createInkBaker } from './ar-ink.js?v=opaque-ink-20261226';
import { applyPosePreset, supportsPosePresets, supportsWideStance } from './pose-presets.js?v=jeice-guldo-20261224';

const BONE_DEFS=[['hip','腰'],['supine','胴の付け根'],['chest','胸'],['neck','首'],['head','頭'],['LeftShoulder','左肩'],['LeftUpperArm','左上腕'],['LeftElbow','左ひじ'],['LeftWrist','左手首'],['RightShoulder','右肩'],['RightUpperArm','右上腕'],['RightElbow','右ひじ'],['RightWrist','右手首'],['LeftUpperLeg','左脚'],['LeftKnee','左ひざ'],['LeftAnkle','左足首'],['RightUpperLeg','右脚'],['RightKnee','右ひざ'],['RightAnkle','右足首']];
const $=s=>document.querySelector(s), viewport=$('#viewport'), status=$('#status'), files=$('#files'), modelSelect=$('#models'), jointSelect=$('#joint');
const scene=new THREE.Scene();scene.background=new THREE.Color('#121a27');
const camera=new THREE.PerspectiveCamera(45,1,.001,10000);camera.position.set(0,1.5,4);
const renderer=new THREE.WebGLRenderer({antialias:true});renderer.setPixelRatio(Math.min(devicePixelRatio||1,2));renderer.outputColorSpace=THREE.SRGBColorSpace;viewport.prepend(renderer.domElement);
scene.add(new THREE.HemisphereLight(0xddeaff,0x323846,2.2));const key=new THREE.DirectionalLight(0xffffff,2.2);key.position.set(3,5,4);scene.add(key);const grid=new THREE.GridHelper(10,20,0x61728a,0x344052);grid.position.y=-.002;scene.add(grid);
const controls=new OrbitControls(camera,renderer.domElement);controls.enableDamping=true;controls.target.set(0,1,0);
const markerRoot=new THREE.Group();scene.add(markerRoot);let boneLines=null;const loader=new GLTFLoader();const models=[];let active=null,dragMode=false,dragged=null,lastPointer=null,arUrl=null;
let moveMode=false,modelDrag=null,teamUndo=null;
function setStatus(s){status.textContent=s}function sizeRenderer(){const r=viewport.getBoundingClientRect();renderer.setSize(r.width,r.height,false);camera.aspect=r.width/Math.max(r.height,1);camera.updateProjectionMatrix()}new ResizeObserver(sizeRenderer).observe(viewport);sizeRenderer();
function disableControls(value){['#joint','#x','#y','#z','#scale','#drag-toggle','#reset-joint','#reset-all','#make-ar'].forEach(s=>$(s).disabled=value)}
function clearMarkers(){while(markerRoot.children.length){const o=markerRoot.children[0];markerRoot.remove(o);o.geometry?.dispose();if(!Array.isArray(o.material))o.material?.dispose();}if(boneLines){scene.remove(boneLines);boneLines.geometry.dispose();boneLines.material.dispose();boneLines=null;}}
function populateJoints(){jointSelect.replaceChildren();const labels=new Map(BONE_DEFS);for(const [name] of active.bones){const op=document.createElement('option');op.value=name;op.textContent=labels.get(name)||name.replace(/^ai_joint_(\d+)$/i,'AI関節 $1');jointSelect.append(op)}jointSelect.disabled=jointSelect.options.length===0;$('#x').disabled=$('#y').disabled=$('#z').disabled=jointSelect.disabled;$('#reset-joint').disabled=$('#reset-all').disabled=jointSelect.disabled;}
function makeMarkers(){clearMarkers();if(!active)return;const radius=Math.max(active.radius*.018,.012);for(const [name,bone] of active.bones){const mesh=new THREE.Mesh(new THREE.SphereGeometry(radius,14,10),new THREE.MeshBasicMaterial({color:0x55d6f4,depthTest:false}));mesh.name=name;mesh.renderOrder=999;mesh.userData.bone=bone;markerRoot.add(mesh)}const connections=[];for(const [,bone] of active.bones)if(bone.parent?.isBone&&active.bones.has(bone.parent.name))connections.push(bone);if(connections.length){const geometry=new THREE.BufferGeometry();geometry.setAttribute('position',new THREE.Float32BufferAttribute(new Float32Array(connections.length*6),3));boneLines=new THREE.LineSegments(geometry,new THREE.LineBasicMaterial({color:0x55d6f4,transparent:true,opacity:.72,depthTest:false}));boneLines.renderOrder=998;boneLines.userData.bones=connections;scene.add(boneLines)}updateMarkers()}
function updateMarkers(){if(!active)return;active.root.updateMatrixWorld(true);for(const marker of markerRoot.children){marker.position.copy(marker.userData.bone.getWorldPosition(new THREE.Vector3()));marker.material.color.set(marker.name===jointSelect.value?0xffaa58:(dragged===marker?0xff7c47:0x55d6f4))}if(boneLines){const positions=boneLines.geometry.attributes.position.array;boneLines.userData.bones.forEach((bone,i)=>{const a=bone.parent.getWorldPosition(new THREE.Vector3()),b=bone.getWorldPosition(new THREE.Vector3());positions.set(a.toArray(),i*6);positions.set(b.toArray(),i*6+3)});boneLines.geometry.attributes.position.needsUpdate=true;boneLines.geometry.computeBoundingSphere()}}
function chosenJoint(){return active?.bones.get(jointSelect.value)}
function setGroundOffset(model,value){
  const previous=model.groundOffset||0;
  model.root.position.y+=value-previous;
  model.groundOffset=value;
  model.root.updateMatrixWorld(true);
}
function setDisplayScale(model,value){
  const offset=(model.groundOffset||0)*value/Math.max(model.scaleFactor||1,1e-8);
  model.root.scale.copy(model.scaleBase).multiplyScalar(value);
  model.root.position.copy(model.basePosition).multiplyScalar(value);
  model.groundOffset=0;
  setGroundOffset(model,offset);
  model.scaleFactor=value;
}
function capturePose(model){
  const snapshot=new Map([...model.rest.keys()].map(bone=>[bone,{
    rotation:bone.quaternion.clone(),angles:[...(model.angles.get(bone)||[0,0,0])]
  }]));
  snapshot.groundOffset=model.groundOffset||0;
  return snapshot;
}
function restorePose(model,snapshot){
  setGroundOffset(model,snapshot.groundOffset||0);
  for(const [bone,entry] of snapshot){
    bone.quaternion.copy(entry.rotation);model.angles.set(bone,[...entry.angles]);
  }
  model.root.updateMatrixWorld(true);
}
async function poseModelKey(buffer,file){
  if(globalThis.crypto?.subtle){
    const digest=await crypto.subtle.digest('SHA-256',buffer);
    return 'figure-poses-v1:'+Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join('');
  }
  return 'figure-poses-v1:'+JSON.stringify([file.name,file.size,file.lastModified]);
}
function readSavedPoses(model){
  try{
    const value=JSON.parse(localStorage.getItem(model.poseKey)||'[]');
    return Array.isArray(value)?value:[];
  }catch{return []}
}
function writeSavedPoses(model,poses){
  try{localStorage.setItem(model.poseKey,JSON.stringify(poses));return true;}
  catch{setStatus('姿勢を保存できませんでした。ブラウザーの保存容量や設定を確認してください。');return false;}
}
function applySavedPose(model,pose){
  setGroundOffset(model,(Number.isFinite(pose.groundOffset)?pose.groundOffset:0)*model.root.scale.y);
  let count=0;
  for(const [name,q] of Object.entries(pose.rotations||{})){
    const bone=model.bones.get(name);
    if(!bone||!Array.isArray(q)||q.length!==4||!q.every(Number.isFinite))continue;
    const rotation=new THREE.Quaternion(...q);
    if(rotation.lengthSq()<1e-8)continue;
    bone.quaternion.copy(rotation.normalize());
    const relative=model.rest.get(bone).clone().invert().multiply(bone.quaternion);
    const e=new THREE.Euler().setFromQuaternion(relative,'XYZ');
    model.angles.set(bone,[e.x,e.y,e.z].map(v=>Math.round(THREE.MathUtils.radToDeg(v))));
    count++;
  }
  model.root.updateMatrixWorld(true);
  return count;
}
function refreshSavedPoses(){
  const list=$('#saved-poses');list.replaceChildren();
  $('#pose-name').disabled=$('#save-pose').disabled=!active;
  if(!active)return;
  for(const pose of readSavedPoses(active)){
    if(typeof pose.name!=='string')continue;
    const row=document.createElement('div');row.className='row';
    const apply=document.createElement('button');apply.textContent=pose.name;
    const remove=document.createElement('button');remove.textContent='削除';remove.className='secondary';
    apply.addEventListener('click',()=>{
      const before=capturePose(active);
      // Reset joints omitted from a saved pose to their original rotations.
      for(const [bone,rotation] of active.rest){bone.quaternion.copy(rotation);active.angles.set(bone,[0,0,0]);}
      if(!applySavedPose(active,pose)){restorePose(active,before);setStatus('対応する関節がありません。');return;}
      active.poseUndo=before;showAngles();updateMarkers();invalidateAr();refreshPoseButtons();
      setStatus(`${pose.name}を適用しました。`);
    });
    remove.addEventListener('click',()=>{
      if(!confirm(`${pose.name}を削除しますか？`))return;
      if(writeSavedPoses(active,readSavedPoses(active).filter(p=>p.name!==pose.name)))refreshSavedPoses();
    });
    row.append(apply,remove);list.append(row);
  }
}
$('#save-pose').addEventListener('click',()=>{
  if(!active)return;
  const name=$('#pose-name').value.trim();
  if(!name){setStatus('保存する姿勢の名前を入力してください。');return;}
  const poses=readSavedPoses(active),existing=poses.findIndex(p=>p.name===name);
  if(existing>=0&&!confirm(`${name}を現在の姿勢で上書きしますか？`))return;
  const rotations=Object.fromEntries([...active.bones].map(([boneName,bone])=>[boneName,bone.quaternion.toArray()]));
  const pose={name,rotations,groundOffset:(active.groundOffset||0)/Math.max(active.root.scale.y,1e-8)};
  if(existing>=0)poses[existing]=pose;else poses.push(pose);
  if(writeSavedPoses(active,poses)){
    $('#pose-name').value='';refreshSavedPoses();setStatus(`${name}を保存しました。`);
  }
});
function refreshPoseButtons(){
  const supported=Boolean(active&&supportsPosePresets(active.bones));
  document.querySelectorAll('[data-pose]').forEach(button=>{
    const needsLegs=['wide','crouch','slide','kneel-left','kneel-right','lunge',
      'ginyu','jeice','burter','recoome','guldo'].includes(button.dataset.pose);
    button.disabled=!supported||(needsLegs&&!supportsWideStance(active.bones));
  });
  $('#undo-pose').disabled=!active?.poseUndo;
  $('#ginyu-team').disabled=models.filter(m=>m.stage.visible&&supportsWideStance(m.bones)).length<5;
  $('#undo-team').disabled=!teamUndo;
  refreshSavedPoses();
  $('#pose-help').textContent=!active?'対応する人型モデルを読み込むと使えます。適用後も関節を個別に調整できます。'
    :supported?'気を付けでは両腕を体の横へ下ろし、脚をまっすぐにします。適用後も個別に調整できます。'
    :'このモデルの肩・ひじ・手首を特定できないため、ポーズボタンを使用できません。';
}
document.querySelectorAll('[data-pose]').forEach(button=>button.addEventListener('click',()=>{
  if(!active||!supportsPosePresets(active.bones))return;
  const before=capturePose(active);
  try{
    setGroundOffset(active,0);
    const offset=applyPosePreset(active,button.dataset.pose);
    setGroundOffset(active,offset);
    active.poseUndo=before;showAngles();updateMarkers();invalidateAr();refreshPoseButtons();
    setStatus(`${button.textContent}の姿勢を適用しました。関節を個別に調整できます。`);
  }catch(error){
    restorePose(active,before);showAngles();updateMarkers();setStatus(error.message);
  }
}));
$('#undo-pose').addEventListener('click',()=>{
  if(!active?.poseUndo)return;
  restorePose(active,active.poseUndo);active.poseUndo=null;
  showAngles();updateMarkers();invalidateAr();refreshPoseButtons();
  setStatus('ポーズ適用前の関節の姿勢に戻しました。');
});
function applyJointAngles(bone,angles){bone.quaternion.copy(active.rest.get(bone)).multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(THREE.MathUtils.degToRad(angles[0]),THREE.MathUtils.degToRad(angles[1]),THREE.MathUtils.degToRad(angles[2]),'XYZ')))}
function setAngles(){if(!active)return;const bone=chosenJoint();if(!bone)return;const xyz=['#x','#y','#z'].map(s=>Number($(s).value));active.angles.set(bone,xyz);$('#xv').textContent=xyz[0]+'°';$('#yv').textContent=xyz[1]+'°';$('#zv').textContent=xyz[2]+'°';applyJointAngles(bone,xyz);updateMarkers();invalidateAr()}
function invalidateAr(){if(arUrl){URL.revokeObjectURL(arUrl);arUrl=null}$('#ar-link').removeAttribute('href');$('#ar-link').setAttribute('aria-disabled','true');$('#ar-link').textContent='準備後にここからARを開く'}
function prepareModel(model){
  const box=new THREE.Box3().setFromObject(model.root),height=box.getSize(new THREE.Vector3()).y;
  if(!Number.isFinite(height)||height<1e-8)throw new Error('モデルの大きさを取得できません。');
  model.root.scale.multiplyScalar(1.7/height);model.root.updateMatrixWorld(true);
  const normalized=new THREE.Box3().setFromObject(model.root),size=normalized.getSize(new THREE.Vector3());
  model.root.position.sub(normalized.getCenter(new THREE.Vector3()));
  model.root.position.y+=size.y/2;
  model.scaleBase=model.root.scale.clone();model.basePosition=model.root.position.clone();model.scaleFactor=1;
  model.radius=size.length();model.baseWidth=Math.max(size.x,.25);
  model.stage=new THREE.Group();model.stage.name=model.name+'_position';
  model.stage.add(model.root);scene.add(model.stage);model.stage.updateMatrixWorld(true);
}
function fitVisibleModels(){
  const bounds=new THREE.Box3();
  for(const model of models)if(model.stage.visible){
    model.stage.updateMatrixWorld(true);bounds.expandByObject(model.stage,true);
  }
  if(bounds.isEmpty())return;
  const sphere=bounds.getBoundingSphere(new THREE.Sphere()),radius=Math.max(sphere.radius,.2);
  const vertical=THREE.MathUtils.degToRad(camera.fov/2);
  const horizontal=Math.atan(Math.tan(vertical)*camera.aspect);
  const distance=radius/Math.sin(Math.min(vertical,horizontal))*1.12;
  const direction=camera.position.clone().sub(controls.target).normalize();
  if(direction.lengthSq()<.5)direction.set(0,.12,1).normalize();
  controls.target.copy(sphere.center);camera.position.copy(sphere.center).addScaledVector(direction,distance);
  camera.near=Math.max(distance/1000,.001);camera.far=Math.max(distance*30,100);
  camera.updateProjectionMatrix();controls.update();
}
function arrangeModels(start=0){
  const added=models.slice(start);
  if(!added.length)return;
  const gap=.35;
  if(start===0){
    const total=added.reduce((sum,m)=>sum+m.baseWidth*m.scaleFactor,0)+gap*(added.length-1);
    let x=-total/2;
    for(const m of added){const width=m.baseWidth*m.scaleFactor;m.stage.position.set(x+width/2,0,0);x+=width+gap;}
  }else{
    let x=Math.max(...models.slice(0,start).map(m=>m.stage.position.x+m.baseWidth*m.scaleFactor/2))+gap;
    for(const m of added){const width=m.baseWidth*m.scaleFactor;m.stage.position.set(x+width/2,0,0);x+=width+gap;}
  }
  for(const m of models)m.stage.updateMatrixWorld(true);
  syncModelPanel();updateMarkers();invalidateAr();fitVisibleModels();
}
function syncModelPanel(){
  const list=$('#model-visibility');list.replaceChildren();
  models.forEach((m,i)=>{
    const label=document.createElement('label'),check=document.createElement('input');
    label.className='model-check';check.type='checkbox';check.checked=m.stage.visible;
    check.addEventListener('change',()=>{
      if(!check.checked&&!models.some(other=>other!==m&&other.stage.visible)){check.checked=true;return;}
      m.stage.visible=check.checked;
      if(m===active&&!m.stage.visible){
        const next=models.findIndex(other=>other.stage.visible);
        selectModel(next);
      }else{syncModelPanel();refreshPoseButtons();invalidateAr();}
    });
    label.append(check,document.createTextNode(`${i+1}. ${m.name}`));list.append(label);
  });
  for(const axis of ['x','y','z']){
    const input=$('#model-'+axis);input.disabled=!active;
    if(active)input.value=String(Math.round(active.stage.position[axis]*100)/100);
  }
  $('#layout-row').disabled=$('#fit-view').disabled=!models.length;
  $('#move-model').disabled=!active;
}
function selectModel(index){
  if(!models[index])return;
  active=models[index];active.stage.visible=true;modelSelect.value=String(index);
  active.stage.updateMatrixWorld(true);
  populateJoints();makeMarkers();
  $('#scale').value=String(active.scaleFactor);$('#scale-value').textContent=active.scaleFactor.toFixed(2)+'倍';
  disableControls(false);refreshPoseButtons();if(jointSelect.options.length)showAngles();
  syncModelPanel();invalidateAr();
  setStatus(`${active.name}を操作中。ほかの表示モデルはそのまま残ります。`);
}
$('#layout-row').addEventListener('click',()=>arrangeModels());
$('#fit-view').addEventListener('click',fitVisibleModels);
for(const axis of ['x','y','z'])$('#model-'+axis).addEventListener('change',event=>{
  if(!active)return;
  const value=event.target.valueAsNumber;
  if(!Number.isFinite(value)){syncModelPanel();return;}
  active.stage.position[axis]=value;active.stage.updateMatrixWorld(true);updateMarkers();invalidateAr();
});
function showAngles(){const b=chosenJoint();if(!b)return;const angles=active.angles.get(b)||[0,0,0];['#x','#y','#z'].forEach((s,i)=>{$(s).value=angles[i];$(s+'v').textContent=angles[i]+'°'});}
files.addEventListener('change',async()=>{
  const picked=[...files.files].filter(f=>f.name.toLowerCase().endsWith('.glb'));
  if(!picked.length){setStatus('GLBファイルを選択してください。');return;}
  const start=models.length,errors=[];
  files.disabled=true;setStatus(`${picked.length}個のGLBを読み込んでいます…`);
  try{
    for(const file of picked){
      try{
        const buffer=await file.arrayBuffer(),poseKey=await poseModelKey(buffer,file);
        const gltf=await loader.parseAsync(buffer,''),root=gltf.scene;
        root.name=file.name.replace(/\.glb$/i,'');
        const bones=new Map();root.traverse(o=>{if(o.isBone&&!bones.has(o.name))bones.set(o.name,o);});
        if(!bones.size)throw new Error('先にリギング済みGLBを保存してください。');
        const rest=new Map([...bones.values()].map(b=>[b,b.quaternion.clone()]));
        const angles=new Map([...bones.values()].map(b=>[b,[0,0,0]]));
        const model={name:root.name,root,bones,rest,angles,poseKey};
        prepareModel(model);models.push(model);
        const option=document.createElement('option');option.value=String(models.length-1);
        option.textContent=`${models.length}. ${model.name}`;modelSelect.append(option);
      }catch(error){console.error(error);errors.push(`${file.name} — ${error.message}`);}
    }
    if(models.length>start){
      modelSelect.disabled=false;arrangeModels(start);selectModel(start);
    }
    if(errors.length)setStatus('読み込みできなかったファイル：'+errors.join(' / '));
  }finally{files.disabled=false;files.value='';}
});
modelSelect.addEventListener('change',()=>selectModel(Number(modelSelect.value)));jointSelect.addEventListener('change',showAngles);['#x','#y','#z'].forEach(s=>$(s).addEventListener('input',setAngles));
$('#scale').addEventListener('input',()=>{if(!active)return;const v=Number($('#scale').value);setDisplayScale(active,v);$('#scale-value').textContent=v.toFixed(2)+'倍';updateMarkers();invalidateAr()});
$('#reset-joint').addEventListener('click',()=>{const b=chosenJoint();if(!b)return;active.angles.set(b,[0,0,0]);applyJointAngles(b,[0,0,0]);showAngles();updateMarkers();invalidateAr()});$('#reset-all').addEventListener('click',()=>{for(const [b,q] of active.rest){active.angles.set(b,[0,0,0]);b.quaternion.copy(q)}setGroundOffset(active,0);setDisplayScale(active,1);$('#scale').value='1';$('#scale-value').textContent='1.00倍';showAngles();updateMarkers();invalidateAr()});
$('#drag-toggle').addEventListener('click',e=>{dragMode=!dragMode;controls.enabled=!dragMode;e.currentTarget.textContent=`関節をつかんで動かす：${dragMode?'ON':'OFF'}`;e.currentTarget.setAttribute('aria-pressed',String(dragMode));dragged=null;$('#direct-help').textContent=dragMode?'青い関節点をドラッグすると、動かした分だけ角度が積み上がります。視点操作は停止中です。':'一覧で関節を選び、角度スライダーで細かく調整できます。';setStatus(dragMode?'ドラッグ操作中：青い関節点をつかんで動かしてください。':'関節操作を選択してください。青い点をドラッグするか、角度スライダーを動かせます。')});
function hitMarker(event){const rect=renderer.domElement.getBoundingClientRect(),p=new THREE.Vector2((event.clientX-rect.left)/rect.width*2-1,-((event.clientY-rect.top)/rect.height)*2+1),ray=new THREE.Raycaster();ray.setFromCamera(p,camera);return ray.intersectObjects(markerRoot.children)[0]?.object||null}
renderer.domElement.addEventListener('pointerdown',e=>{if(!dragMode)return;dragged=hitMarker(e);if(dragged){lastPointer=new THREE.Vector2(e.clientX,e.clientY);renderer.domElement.setPointerCapture(e.pointerId);jointSelect.value=dragged.name;showAngles();e.preventDefault()}});renderer.domElement.addEventListener('pointermove',e=>{if(!dragged)return;const dx=e.clientX-lastPointer.x,dy=e.clientY-lastPointer.y,bone=dragged.userData.bone,angles=active.angles.get(bone)||[0,0,0];angles[0]=THREE.MathUtils.clamp(angles[0]-dy*1.2,-180,180);angles[1]=THREE.MathUtils.clamp(angles[1]+dx*1.2,-180,180);active.angles.set(bone,angles);applyJointAngles(bone,angles);lastPointer.set(e.clientX,e.clientY);showAngles();updateMarkers();invalidateAr();e.preventDefault()});renderer.domElement.addEventListener('pointerup',()=>dragged=null);renderer.domElement.addEventListener('pointercancel',()=>dragged=null);
// Quick Look can lose black lettering when its color is carried by a
// transparent PNG. Export uniform black decals as black + a separate mask.
function prepareArMaterials(){
  const materials=new Map(),masks=new Map(),owned=[];
  function blackMask(texture){
    if(masks.has(texture))return masks.get(texture);
    masks.set(texture,null);
    const image=texture.image;
    if(!image?.width||!image?.height)return null;
    try{
      const scale=Math.min(1,1024/Math.max(image.width,image.height));
      const canvas=document.createElement('canvas');
      canvas.width=Math.max(1,Math.round(image.width*scale));
      canvas.height=Math.max(1,Math.round(image.height*scale));
      const ctx=canvas.getContext('2d',{willReadFrequently:true});
      ctx.drawImage(image,0,0,canvas.width,canvas.height);
      const pixels=ctx.getImageData(0,0,canvas.width,canvas.height),data=pixels.data;
      let transparent=0,ink=0,colored=0;
      for(let i=0;i<data.length;i+=4){
        const alpha=data[i+3];
        if(alpha<32)transparent++;
        if(alpha>=128){
          ink++;
          if(Math.max(data[i],data[i+1],data[i+2])>16)colored++;
        }
      }
      if(!ink||!transparent||colored/ink>.01)return null;
      for(let i=0;i<data.length;i+=4){
        const value=data[i+3]>=128?255:0;
        data[i]=data[i+1]=data[i+2]=value;data[i+3]=255;
      }
      ctx.putImageData(pixels,0,0);
      const mask=new THREE.CanvasTexture(canvas);
      mask.colorSpace=THREE.NoColorSpace;mask.flipY=texture.flipY;
      mask.channel=texture.channel;mask.wrapS=texture.wrapS;mask.wrapT=texture.wrapT;
      mask.offset.copy(texture.offset);mask.repeat.copy(texture.repeat);
      mask.center.copy(texture.center);mask.rotation=texture.rotation;
      mask.updateMatrix();owned.push(mask);masks.set(texture,mask);return mask;
    }catch{return null;}
  }
  function prepare(material){
    if(!material||Array.isArray(material))return Array.isArray(material)?material.map(prepare):material;
    if(materials.has(material))return materials.get(material);
    const mask=material.map&&!material.alphaMap&&material.opacity>=.99?blackMask(material.map):null;
    if(!mask){materials.set(material,material);return material;}
    const decal=material.clone();
    decal.map=null;decal.color.set(0x000000);decal.alphaMap=mask;
    decal.transparent=false;decal.alphaTest=.5;decal.opacity=1;
    if(decal.emissive){decal.emissive.set(0x000000);decal.emissiveMap=null;}
    owned.push(decal);materials.set(material,decal);return decal;
  }
  return {prepare,dispose:()=>owned.forEach(item=>item.dispose())};
}
function bakeModel(model,arMaterials,inkBaker){
  model.stage.updateMatrixWorld(true);
  const copy=new THREE.Group();copy.name=model.name+'_AR';
  model.root.traverseVisible(o=>{
    if(!o.isMesh)return;
    const geometry=o.geometry.clone();
    if(o.isSkinnedMesh||o.morphTargetInfluences?.length){
      const pos=geometry.getAttribute('position');
      for(let i=0;i<pos.count;i++){
        const v=o.getVertexPosition(i,new THREE.Vector3());
        pos.setXYZ(i,v.x,v.y,v.z);
      }
      pos.needsUpdate=true;geometry.computeVertexNormals();
      geometry.morphAttributes={};geometry.morphTargetsRelative=false;
    }
    // USDZExporter reads local matrices. Bake the complete world transform
    // into each mesh so every model retains its stage position in Quick Look.
    geometry.applyMatrix4(o.matrixWorld);
    if(o.matrixWorld.determinant()<0){
      if(!geometry.index){
        geometry.setIndex(Array.from({length:geometry.getAttribute('position').count},(_,i)=>i));
      }
      const index=geometry.index;
      for(let i=0;i+2<index.count;i+=3){
        const b=index.getX(i+1);index.setX(i+1,index.getX(i+2));index.setX(i+2,b);
      }
      index.needsUpdate=true;
    }
    if(!geometry.getAttribute('normal'))geometry.computeVertexNormals();
    const ink=inkBaker.convert(geometry,o.material);
    if(ink)geometry.dispose();
    const mesh=new THREE.Mesh(ink?.geometry||geometry,ink?.material||arMaterials.prepare(o.material));
    mesh.name=o.name;copy.add(mesh);
  });
  copy.updateMatrixWorld(true);
  return copy;
}
$('#make-ar').addEventListener('click',async()=>{
  if(!active)return;
  const button=$('#make-ar');button.disabled=true;setStatus('表示中のモデルをAR用データに変換しています…');
  const snapshot=new THREE.Group();
  const arMaterials=prepareArMaterials();
  const inkBaker=createInkBaker();
  try{
    for(const model of models)if(model.stage.visible)snapshot.add(bakeModel(model,arMaterials,inkBaker));
    const arScene=new THREE.Scene();arScene.add(snapshot);arScene.updateMatrixWorld(true);
    const bytes=await new USDZExporter().parseAsync(arScene,{quickLookCompatible:true,includeAnchoringProperties:true});
    if(arUrl)URL.revokeObjectURL(arUrl);
    arUrl=URL.createObjectURL(new Blob([bytes],{type:'model/vnd.usdz+zip'}));
    const link=$('#ar-link');link.href=arUrl;link.setAttribute('aria-disabled','false');
    link.textContent='表示中のモデルをARで配置';
    setStatus(inkBaker.count
      ? `ARデータを準備しました。黒い文字素材 ${inkBaker.count} 個をメッシュに変換しました。`
      : 'ARデータを準備しました。下のリンクからARを開けます。');
  }catch(e){console.error(e);setStatus('ARデータの作成に失敗しました: '+(e?.message||e));}
  finally{snapshot.traverse(o=>o.geometry?.dispose());arMaterials.dispose();inkBaker.dispose();button.disabled=false;}
});
function animate(){requestAnimationFrame(animate);controls.update();updateMarkers();renderer.render(scene,camera)}animate();window.addEventListener('beforeunload',()=>{if(arUrl)URL.revokeObjectURL(arUrl)});

function setMoveMode(enabled){
  moveMode=enabled;modelDrag=null;dragged=null;
  controls.enabled=!moveMode&&!dragMode;
  $('#move-model').textContent=`モデルをドラッグ移動：${moveMode?'ON':'OFF'}`;
  $('#move-model').setAttribute('aria-pressed',String(moveMode));
  renderer.domElement.style.cursor=moveMode?'move':'';
}
$('#move-model').addEventListener('click',()=>{
  if(dragMode)$('#drag-toggle').click();
  setMoveMode(!moveMode);
  setStatus(moveMode?'モデルをドラッグして床に沿って移動できます。':'モデルの移動を終了しました。');
});
$('#drag-toggle').addEventListener('click',()=>{if(moveMode)setMoveMode(false);});
function pointerRay(event){
  const r=renderer.domElement.getBoundingClientRect();
  const point=new THREE.Vector2((event.clientX-r.left)/r.width*2-1,-(event.clientY-r.top)/r.height*2+1);
  const ray=new THREE.Raycaster();ray.setFromCamera(point,camera);return ray;
}
renderer.domElement.addEventListener('pointerdown',event=>{
  if(!moveMode||event.button!==0)return;
  const ray=pointerRay(event);
  const visible=models.filter(m=>m.stage.visible);
  for(const m of visible)m.stage.updateMatrixWorld(true);
  const hits=ray.intersectObjects(visible.map(m=>m.stage),true);
  if(!hits.length)return;
  let object=hits[0].object;
  while(object&&!visible.some(m=>m.stage===object))object=object.parent;
  const model=visible.find(m=>m.stage===object);
  if(!model)return;
  selectModel(models.indexOf(model));
  const plane=new THREE.Plane(new THREE.Vector3(0,1,0),-model.stage.position.y);
  const point=ray.ray.intersectPlane(plane,new THREE.Vector3());
  if(!point)return;
  modelDrag={model,plane,point,origin:model.stage.position.clone(),pointer:event.pointerId};
  renderer.domElement.setPointerCapture(event.pointerId);event.preventDefault();
});
renderer.domElement.addEventListener('pointermove',event=>{
  if(!modelDrag||event.pointerId!==modelDrag.pointer)return;
  const point=pointerRay(event).ray.intersectPlane(modelDrag.plane,new THREE.Vector3());
  if(!point)return;
  const {model,origin}=modelDrag;
  model.stage.position.copy(origin).add(point.sub(modelDrag.point));
  model.stage.updateMatrixWorld(true);
  for(const axis of ['x','y','z'])$('#model-'+axis).value=String(Math.round(model.stage.position[axis]*100)/100);
  updateMarkers();invalidateAr();event.preventDefault();
});
for(const event of ['pointerup','pointercancel','lostpointercapture']){
  renderer.domElement.addEventListener(event,()=>{modelDrag=null;});
}

$('#ginyu-team').addEventListener('click',()=>{
  const team=models.filter(m=>m.stage.visible&&supportsWideStance(m.bones)).slice(0,5);
  if(team.length<5)return;
  const roles=['ginyu','jeice','burter','recoome','guldo'];
  // Match the reference: Ginyu in front, Jeice behind him, Recoome and
  // Burter at the back, and Guldo at the front left.
  const slots=[[0,.65],[.05,-.10],[1.05,-.65],[-1,-.65],[-1,.65]];
  const scales=[1,.96,1.10,1.06,.64];
  const before=team.map(model=>({model,position:model.stage.position.clone(),scale:model.scaleFactor,pose:capturePose(model)}));
  // Keep the figures close enough to overlap visually, as in the reference.
  const spacing=.95;
  try{
    team.forEach((model,i)=>{
      setGroundOffset(model,0);
      setDisplayScale(model,scales[i]);
      setGroundOffset(model,applyPosePreset(model,roles[i]));
      model.stage.position.set(slots[i][0]*spacing,0,slots[i][1]);
      model.stage.updateMatrixWorld(true);
    });
    teamUndo=before;selectModel(models.indexOf(team[0]));fitVisibleModels();
    setStatus('5体に特戦隊のポーズと隊形を適用しました。各モデルを個別に調整できます。');
  }catch(error){
    for(const entry of before){
      setGroundOffset(entry.model,0);setDisplayScale(entry.model,entry.scale);
      entry.model.stage.position.copy(entry.position);restorePose(entry.model,entry.pose);
      entry.model.stage.updateMatrixWorld(true);
    }
    updateMarkers();setStatus('隊形を適用できませんでした：'+error.message);
  }
  refreshPoseButtons();invalidateAr();
});
$('#undo-team').addEventListener('click',()=>{
  if(!teamUndo)return;
  for(const {model,position,scale,pose} of teamUndo){
    setGroundOffset(model,0);setDisplayScale(model,scale);
    model.stage.position.copy(position);restorePose(model,pose);model.stage.updateMatrixWorld(true);
  }
  teamUndo=null;syncModelPanel();$('#scale').value=String(active.scaleFactor);
  $('#scale-value').textContent=active.scaleFactor.toFixed(2)+'倍';
  updateMarkers();refreshPoseButtons();invalidateAr();
  setStatus('特戦隊の配置と姿勢を元に戻しました。');
});
