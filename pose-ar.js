import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { USDZExporter } from 'three/addons/exporters/USDZExporter.js';
import { applyPosePreset, supportsPosePresets, supportsWideStance } from './pose-presets.js?v=football-poses-20261220';

const BONE_DEFS=[['hip','腰'],['supine','胴の付け根'],['chest','胸'],['neck','首'],['head','頭'],['LeftShoulder','左肩'],['LeftUpperArm','左上腕'],['LeftElbow','左ひじ'],['LeftWrist','左手首'],['RightShoulder','右肩'],['RightUpperArm','右上腕'],['RightElbow','右ひじ'],['RightWrist','右手首'],['LeftUpperLeg','左脚'],['LeftKnee','左ひざ'],['LeftAnkle','左足首'],['RightUpperLeg','右脚'],['RightKnee','右ひざ'],['RightAnkle','右足首']];
const $=s=>document.querySelector(s), viewport=$('#viewport'), status=$('#status'), files=$('#files'), modelSelect=$('#models'), jointSelect=$('#joint');
const scene=new THREE.Scene();scene.background=new THREE.Color('#121a27');
const camera=new THREE.PerspectiveCamera(45,1,.001,10000);camera.position.set(0,1.5,4);
const renderer=new THREE.WebGLRenderer({antialias:true});renderer.setPixelRatio(Math.min(devicePixelRatio||1,2));renderer.outputColorSpace=THREE.SRGBColorSpace;viewport.prepend(renderer.domElement);
scene.add(new THREE.HemisphereLight(0xddeaff,0x323846,2.2));const key=new THREE.DirectionalLight(0xffffff,2.2);key.position.set(3,5,4);scene.add(key);const grid=new THREE.GridHelper(10,20,0x61728a,0x344052);grid.position.y=-.002;scene.add(grid);
const controls=new OrbitControls(camera,renderer.domElement);controls.enableDamping=true;controls.target.set(0,1,0);
const markerRoot=new THREE.Group();scene.add(markerRoot);let boneLines=null;const loader=new GLTFLoader();const models=[];let active=null,dragMode=false,dragged=null,lastPointer=null,arUrl=null;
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
  const ratio=(model.groundOffset||0)/Math.max(model.root.scale.y,1e-8);
  model.root.scale.copy(model.scaleBase).multiplyScalar(value);
  setGroundOffset(model,ratio*model.root.scale.y);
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
    const needsLegs=['wide','crouch','slide','kneel-left','kneel-right','lunge'].includes(button.dataset.pose);
    button.disabled=!supported||(needsLegs&&!supportsWideStance(active.bones));
  });
  $('#undo-pose').disabled=!active?.poseUndo;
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
function selectModel(index){
  if(active)scene.remove(active.root);
  active=models[index];scene.add(active.root);
  const box=new THREE.Box3().setFromObject(active.root),size=box.getSize(new THREE.Vector3());
  if(!active.centered){
    active.root.position.sub(box.getCenter(new THREE.Vector3()));
    active.root.position.y+=size.y/2;
    active.scaleBase=active.root.scale.clone();active.scaleFactor=1;active.centered=true;
  }
  active.radius=size.length();active.root.updateMatrixWorld(true);
  controls.target.set(0,size.y*.45,0);
  camera.position.set(0,size.y*.55,Math.max(active.radius*1.35,.5));
  camera.near=Math.max(active.radius/1000,.001);camera.far=Math.max(active.radius*20,100);camera.updateProjectionMatrix();
  populateJoints();makeMarkers();
  $('#scale').value=String(active.scaleFactor);$('#scale-value').textContent=active.scaleFactor.toFixed(2)+'倍';
  disableControls(false);refreshPoseButtons();if(jointSelect.options.length)showAngles();invalidateAr();
  setStatus(`${active.name}を表示中（関節 ${active.bones.size} 個）。一覧からモデルを切り替え、青い点をドラッグして関節を動かせます。`);
}
function showAngles(){const b=chosenJoint();if(!b)return;const angles=active.angles.get(b)||[0,0,0];['#x','#y','#z'].forEach((s,i)=>{$(s).value=angles[i];$(s+'v').textContent=angles[i]+'°'});}
files.addEventListener('change',async()=>{const picked=[...files.files].filter(f=>f.name.toLowerCase().endsWith('.glb'));if(!picked.length){setStatus('GLBファイルを選択してください。');return}setStatus(`${picked.length}個のGLBを読み込んでいます…`);for(const file of picked){try{const buffer=await file.arrayBuffer();const poseKey=await poseModelKey(buffer,file);const gltf=await loader.parseAsync(buffer,'');const root=gltf.scene;root.name=file.name.replace(/\.glb$/i,'');const bones=new Map();root.traverse(o=>{if(o.isBone&&!bones.has(o.name))bones.set(o.name,o)});if(bones.size===0)throw new Error('ボーンがありません。先にリギング済みGLBを保存してください。');const rest=new Map([...bones.values()].map(b=>[b,b.quaternion.clone()]));const angles=new Map([...bones.values()].map(b=>[b,[0,0,0]]));const bounds=new THREE.Box3().setFromObject(root);const model={name:root.name,root,bones,rest,angles,poseKey,radius:bounds.getSize(new THREE.Vector3()).length()};models.push(model);const op=document.createElement('option');op.value=String(models.length-1);op.textContent=model.name;modelSelect.append(op)}catch(e){console.error(e);setStatus(`${file.name}: 読み込み失敗 — ${e.message}`)}}if(models.length){modelSelect.disabled=false;modelSelect.value=String(models.length-1);selectModel(models.length-1)}});
modelSelect.addEventListener('change',()=>selectModel(Number(modelSelect.value)));jointSelect.addEventListener('change',showAngles);['#x','#y','#z'].forEach(s=>$(s).addEventListener('input',setAngles));
$('#scale').addEventListener('input',()=>{if(!active)return;const v=Number($('#scale').value);setDisplayScale(active,v);$('#scale-value').textContent=v.toFixed(2)+'倍';updateMarkers();invalidateAr()});
$('#reset-joint').addEventListener('click',()=>{const b=chosenJoint();if(!b)return;active.angles.set(b,[0,0,0]);applyJointAngles(b,[0,0,0]);showAngles();updateMarkers();invalidateAr()});$('#reset-all').addEventListener('click',()=>{for(const [b,q] of active.rest){active.angles.set(b,[0,0,0]);b.quaternion.copy(q)}setGroundOffset(active,0);setDisplayScale(active,1);$('#scale').value='1';$('#scale-value').textContent='1.00倍';showAngles();updateMarkers();invalidateAr()});
$('#drag-toggle').addEventListener('click',e=>{dragMode=!dragMode;controls.enabled=!dragMode;e.currentTarget.textContent=`関節をつかんで動かす：${dragMode?'ON':'OFF'}`;e.currentTarget.setAttribute('aria-pressed',String(dragMode));dragged=null;$('#direct-help').textContent=dragMode?'青い関節点をドラッグすると、動かした分だけ角度が積み上がります。視点操作は停止中です。':'一覧で関節を選び、角度スライダーで細かく調整できます。';setStatus(dragMode?'ドラッグ操作中：青い関節点をつかんで動かしてください。':'関節操作を選択してください。青い点をドラッグするか、角度スライダーを動かせます。')});
function hitMarker(event){const rect=renderer.domElement.getBoundingClientRect(),p=new THREE.Vector2((event.clientX-rect.left)/rect.width*2-1,-((event.clientY-rect.top)/rect.height)*2+1),ray=new THREE.Raycaster();ray.setFromCamera(p,camera);return ray.intersectObjects(markerRoot.children)[0]?.object||null}
renderer.domElement.addEventListener('pointerdown',e=>{if(!dragMode)return;dragged=hitMarker(e);if(dragged){lastPointer=new THREE.Vector2(e.clientX,e.clientY);renderer.domElement.setPointerCapture(e.pointerId);jointSelect.value=dragged.name;showAngles();e.preventDefault()}});renderer.domElement.addEventListener('pointermove',e=>{if(!dragged)return;const dx=e.clientX-lastPointer.x,dy=e.clientY-lastPointer.y,bone=dragged.userData.bone,angles=active.angles.get(bone)||[0,0,0];angles[0]=THREE.MathUtils.clamp(angles[0]-dy*1.2,-180,180);angles[1]=THREE.MathUtils.clamp(angles[1]+dx*1.2,-180,180);active.angles.set(bone,angles);applyJointAngles(bone,angles);lastPointer.set(e.clientX,e.clientY);showAngles();updateMarkers();invalidateAr();e.preventDefault()});renderer.domElement.addEventListener('pointerup',()=>dragged=null);renderer.domElement.addEventListener('pointercancel',()=>dragged=null);
function bakeScene(){active.root.updateMatrixWorld(true);const copy=new THREE.Group();copy.name=active.name+'_AR';copy.scale.copy(active.root.scale);copy.position.copy(active.root.position);copy.quaternion.copy(active.root.quaternion);const rootInverse=active.root.matrixWorld.clone().invert();active.root.traverse(o=>{if(!o.isMesh||!o.visible)return;const geometry=o.geometry.clone();if(o.isSkinnedMesh){const pos=geometry.getAttribute('position');for(let i=0;i<pos.count;i++){const v=new THREE.Vector3().fromBufferAttribute(pos,i);o.applyBoneTransform(i,v);pos.setXYZ(i,v.x,v.y,v.z)}pos.needsUpdate=true;geometry.computeVertexNormals()}const meshToRoot=rootInverse.clone().multiply(o.matrixWorld);geometry.applyMatrix4(meshToRoot);const mesh=new THREE.Mesh(geometry,o.material);mesh.name=o.name;copy.add(mesh)});copy.updateMatrixWorld(true);return copy}
$('#make-ar').addEventListener('click',async()=>{if(!active)return;const button=$('#make-ar');button.disabled=true;setStatus('現在の姿勢をAR用データに変換しています…');let snapshot=null;try{snapshot=bakeScene();const arScene=new THREE.Scene();arScene.add(snapshot);const bytes=await new USDZExporter().parseAsync(arScene,{quickLookCompatible:true,includeAnchoringProperties:true});if(arUrl)URL.revokeObjectURL(arUrl);arUrl=URL.createObjectURL(new Blob([bytes],{type:'model/vnd.usdz+zip'}));const link=$('#ar-link');link.href=arUrl;link.setAttribute('aria-disabled','false');link.textContent='このモデルをARで配置';setStatus('ARデータを準備しました。下の「このモデルをARで配置」を押してください。');}catch(e){console.error(e);setStatus('ARデータの作成に失敗しました: '+(e?.message||e))}finally{if(snapshot)snapshot.traverse(o=>o.geometry?.dispose());button.disabled=false}});
function animate(){requestAnimationFrame(animate);controls.update();updateMarkers();renderer.render(scene,camera)}animate();window.addEventListener('beforeunload',()=>{if(arUrl)URL.revokeObjectURL(arUrl)});
