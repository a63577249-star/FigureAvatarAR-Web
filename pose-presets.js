import * as THREE from 'three';

// Resolve the editor's 19 joints and common humanoid naming conventions.
function resolveHumanoid(bones) {
  const normalized = new Map();
  for (const [name, bone] of bones) {
    const key = name.toLowerCase().replace(/^mixamorig/, '').replace(/[^a-z0-9\u3040-\u30ff\u3400-\u9fff]/g, '');
    if (!normalized.has(key)) normalized.set(key, bone);
  }
  const find = (...names) => names.map(name => normalized.get(name)).find(Boolean);
  const result = {
    hip: find('hip', 'hips', 'pelvis', '腰'),
    head: find('head', '頭'),
    spine: find('supine', 'spine', 'spine1', '胴の付け根', '上半身')
  };
  for (const side of ['Left', 'Right']) {
    const s = side.toLowerCase(), jp = side === 'Left' ? '左' : '右';
    result[side] = {
      shoulder: find(s+'shoulder', jp+'肩'),
      upper: find(s+'upperarm', s+'arm', jp+'上腕', jp+'腕'),
      elbow: find(s+'elbow', s+'forearm', jp+'ひじ', jp+'肘'),
      wrist: find(s+'wrist', s+'hand', jp+'手首'),
      thigh: find(s+'upperleg', s+'upleg', s+'thigh', jp+'足', jp+'脚'),
      knee: find(s+'knee', s+'leg', s+'calf', jp+'ひざ', jp+'膝'),
      ankle: find(s+'ankle', s+'foot', jp+'足首'),
      editorRig: Boolean(find(s+'upperarm') && find(s+'shoulder'))
    };
  }
  return result;
}

export function supportsPosePresets(bones) {
  const rig = resolveHumanoid(bones);
  return Boolean(rig.hip && rig.head && ['Left','Right'].every(side => {
    const a = rig[side];
    return a.upper && a.elbow && a.wrist;
  }));
}

export function supportsWideStance(bones) {
  const rig = resolveHumanoid(bones);
  return supportsPosePresets(bones) && ['Left','Right'].every(side =>
    rig[side].thigh && rig[side].knee && rig[side].ankle);
}

export function applyPosePreset(model, preset) {
  const rig = resolveHumanoid(model.bones);
  if (!supportsPosePresets(model.bones)) throw new Error('人型の関節を特定できません。');
  const squad = ['ginyu','jeice','burter','recoome','guldo'].includes(preset);
  const legPresets = ['wide','crouch','kneel-left','kneel-right','lunge','slide',
    'ginyu','jeice','burter','recoome','guldo'];
  const usesLegs = legPresets.includes(preset);
  if (usesLegs && !supportsWideStance(model.bones)) throw new Error('脚の関節を特定できません。');
  for (const [bone, rotation] of model.rest) {
    bone.quaternion.copy(rotation);
    model.angles.set(bone, [0,0,0]);
  }
  model.root.updateMatrixWorld(true);
  const position = bone => bone.getWorldPosition(new THREE.Vector3());
  const left = position(rig.Left.upper).sub(position(rig.Right.upper)).normalize();
  const up = position(rig.head).sub(position(rig.hip)).normalize();
  // Construct an orthogonal frame using the model's own left and up axes.
  left.addScaledVector(up, -left.dot(up)).normalize();
  const forward = new THREE.Vector3().crossVectors(left, up).normalize();
  if (left.lengthSq() < 0.5 || forward.lengthSq() < 0.5) throw new Error('モデルの向きを判定できません。');
  const ankleHeight = () => Math.min(...['Left','Right'].map(side => position(rig[side].ankle).y));
  const groundY = usesLegs ? ankleHeight() : 0;
  const footRotations = usesLegs ? Object.fromEntries(['Left','Right'].map(side =>
    [side,rig[side].ankle.getWorldQuaternion(new THREE.Quaternion())])) : {};
  const thighLengths = usesLegs ? Object.fromEntries(['Left','Right'].map(side =>
    [side,position(rig[side].knee).distanceTo(position(rig[side].thigh))])) : {};

  const rotateWorld = (bone, world) => {
    const parent = bone.parent ? bone.parent.getWorldQuaternion(new THREE.Quaternion()) : new THREE.Quaternion();
    bone.quaternion.copy(parent.invert().multiply(world));
  };
  const aim = (bone, child, direction) => {
    if (!bone || !child) return;
    model.root.updateMatrixWorld(true);
    const current = position(child).sub(position(bone)).normalize();
    if (current.lengthSq() < 0.5) return;
    const delta = new THREE.Quaternion().setFromUnitVectors(current, direction.clone().normalize());
    const world = bone.getWorldQuaternion(new THREE.Quaternion()).premultiply(delta);
    rotateWorld(bone, world);
  };
  // Two-bone IK keeps the ankle at the requested position while the knee
  // bends toward the pole. This also keeps both feet level in the crouch.
  const solveLeg = (a, target, pole) => {
    model.root.updateMatrixWorld(true);
    const hip = position(a.thigh), knee = position(a.knee), ankle = position(a.ankle);
    const upper = hip.distanceTo(knee), lower = knee.distanceTo(ankle);
    const axis = target.clone().sub(hip), distance = axis.length();
    if (upper < 1e-8 || lower < 1e-8 || distance < 1e-8) return;
    axis.normalize();
    const reach = THREE.MathUtils.clamp(distance,Math.abs(upper-lower)+1e-6,upper+lower-1e-6);
    const along = (upper*upper-lower*lower+reach*reach)/(2*reach);
    const rise = Math.sqrt(Math.max(0,upper*upper-along*along));
    const bend = pole.clone().addScaledVector(axis,-pole.dot(axis)).normalize();
    const kneeTarget = hip.clone().addScaledVector(axis,along).addScaledVector(bend,rise);
    const ankleTarget = hip.clone().addScaledVector(axis,reach);
    aim(a.thigh,a.knee,kneeTarget.sub(hip));
    model.root.updateMatrixWorld(true);
    aim(a.knee,a.ankle,ankleTarget.sub(position(a.knee)));
  };
  // Place the wrist near a face or across the chest while keeping the elbow
  // on the outside of the body.
  const solveArm = (a, target, pole) => {
    model.root.updateMatrixWorld(true);
    const driver=a.editorRig ? a.shoulder : a.upper;
    const shoulder=position(driver), elbow=position(a.elbow), wrist=position(a.wrist);
    const upper=shoulder.distanceTo(elbow), lower=elbow.distanceTo(wrist);
    const axis=target.clone().sub(shoulder), distance=axis.length();
    if(upper<1e-8 || lower<1e-8 || distance<1e-8)return;
    axis.normalize();
    const reach=THREE.MathUtils.clamp(distance,Math.abs(upper-lower)+1e-6,upper+lower-1e-6);
    const along=(upper*upper-lower*lower+reach*reach)/(2*reach);
    const bend=pole.clone().addScaledVector(axis,-pole.dot(axis)).normalize();
    const elbowTarget=shoulder.clone().addScaledVector(axis,along)
      .addScaledVector(bend,Math.sqrt(Math.max(0,upper*upper-along*along)));
    const wristTarget=shoulder.clone().addScaledVector(axis,reach);
    aim(driver,a.elbow,elbowTarget.clone().sub(shoulder));
    model.root.updateMatrixWorld(true);
    if(driver!==a.upper)aim(a.upper,a.elbow,elbowTarget.clone().sub(position(a.upper)));
    model.root.updateMatrixWorld(true);
    aim(a.elbow,a.wrist,wristTarget.sub(position(a.elbow)));
  };
  if (['crouch','slide'].includes(preset)) {
    const torso = rig.spine || rig.head.parent;
    if (torso?.isBone) {
      const tilt = new THREE.Quaternion().setFromAxisAngle(left,THREE.MathUtils.degToRad(preset==='slide'?-28:14));
      rotateWorld(torso,torso.getWorldQuaternion(new THREE.Quaternion()).premultiply(tilt));
      model.root.updateMatrixWorld(true);
    }
  }
  // Directions use the original model's left/up/forward frame.
  // The captain kneels with arms spread; the others surround him.
  const squadArms = {
    ginyu: {Left:[[.85,-.65,.25],[.85,-.60,.35]],Right:[[-.85,-.65,.25],[-.85,-.60,.35]]},
    jeice: {Left:[[.15,1,.15],[-.15,1,.05]],Right:[[-.7,.35,.40],[.65,.8,.35]]},
    burter: {Left:[[1,.28,.05],[1,.25,.05]],Right:[[-1,.28,.05],[-1,.25,.05]]},
    recoome: {Left:[[-.75,-.5,-.25],[.15,-.3,-1]],Right:[[.85,.8,.05],[.85,.8,.05]]},
    guldo: {Left:[[.55,-.55,.45],[-.65,.85,.55]],Right:[[-.55,-.55,.45],[.65,.85,.55]]}
  };
  const directionFrom = ([x,y,z]) => left.clone().multiplyScalar(x)
    .addScaledVector(up,y).addScaledVector(forward,z);
  if (squad) {
    const turn = preset==='recoome' ? 145 : preset==='jeice' ? -12 : 0;
    if (turn) {
      const q=new THREE.Quaternion().setFromAxisAngle(up,THREE.MathUtils.degToRad(turn));
      rotateWorld(rig.hip,rig.hip.getWorldQuaternion(new THREE.Quaternion()).premultiply(q));
      model.root.updateMatrixWorld(true);
    }
    if(preset==='jeice' && rig.spine){
      const tilt=new THREE.Quaternion().setFromAxisAngle(forward,THREE.MathUtils.degToRad(30));
      rotateWorld(rig.spine,rig.spine.getWorldQuaternion(new THREE.Quaternion()).premultiply(tilt));
      model.root.updateMatrixWorld(true);
    }
    if(preset==='guldo'){
      const nod=new THREE.Quaternion().setFromAxisAngle(left,THREE.MathUtils.degToRad(10));
      rotateWorld(rig.head,rig.head.getWorldQuaternion(new THREE.Quaternion()).premultiply(nod));
      model.root.updateMatrixWorld(true);
    }
    if (rig.spine && (preset==='ginyu' || preset==='burter')) {
      const q=new THREE.Quaternion().setFromAxisAngle(left,THREE.MathUtils.degToRad(preset==='burter'?25:12));
      rotateWorld(rig.spine,rig.spine.getWorldQuaternion(new THREE.Quaternion()).premultiply(q));
      model.root.updateMatrixWorld(true);
    }
    if (preset==='recoome') {
      const q=new THREE.Quaternion().setFromAxisAngle(up,THREE.MathUtils.degToRad(-65));
      rotateWorld(rig.head,rig.head.getWorldQuaternion(new THREE.Quaternion()).premultiply(q));
      model.root.updateMatrixWorld(true);
    }
  }
  for (const side of ['Left','Right']) {
    const a = rig[side], sign = side === 'Left' ? 1 : -1;
    let direction;
    if (preset === 't') direction = left.clone().multiplyScalar(sign);
    else if (preset === 'up') direction = up.clone().addScaledVector(left, sign*0.18);
    else if (preset === 'forward') direction = forward.clone().addScaledVector(left, sign*0.10);
    else if (preset === 'a') direction = up.clone().multiplyScalar(-1).addScaledVector(left, sign*0.72);
    else if (preset === 'attention') direction = up.clone().multiplyScalar(-1).addScaledVector(left, sign*0.10);
    else if (preset === 'wide') direction = up.clone().negate().addScaledVector(left,sign*0.40).addScaledVector(forward,-0.12);
    else if (preset === 'crouch') direction = left.clone().multiplyScalar(sign).addScaledVector(up,-0.10).addScaledVector(forward,0.30);
    else if (preset === 'slide') direction = up.clone().negate().addScaledVector(left,sign*0.38).addScaledVector(forward,-0.38);
    else if (preset === 'lunge') direction = left.clone().multiplyScalar(sign).addScaledVector(up,sign*0.65);
    else if (squad) direction = directionFrom(squadArms[preset][side][0]);
    else if (preset === 'kneel-left' || preset === 'kneel-right') direction = left.clone().multiplyScalar(sign).addScaledVector(up,-0.25).addScaledVector(forward,0.12);
    else throw new Error('ポーズが見つかりません。');
    // The editor's shoulder is the arm socket. Other rigs often use a
    // separate clavicle, so rotate the upper-arm joint on those models.
    if(preset==='jeice' && side==='Right'){
      const width=position(rig.Left.upper).distanceTo(position(rig.Right.upper));
      const target=position(rig.head).addScaledVector(left,-width*.55)
        .addScaledVector(up,-width*.18).addScaledVector(forward,width*.55);
      solveArm(a,target,directionFrom([-1,-.65,.15]));
    }else if(preset==='guldo'){
      const width=position(rig.Left.upper).distanceTo(position(rig.Right.upper));
      const target=side==='Right'
        ? position(rig.head).addScaledVector(up,-width*.25).addScaledVector(forward,width*.55)
        : position(rig.hip).addScaledVector(up,width*.72)
          .addScaledVector(forward,width*.65).addScaledVector(left,-width*.32);
      solveArm(a,target,directionFrom([sign,-.7,.25]));
    }else{
      const driver = a.editorRig ? a.shoulder : a.upper;
      aim(driver, a.elbow, direction);
      if (driver !== a.upper) aim(a.upper, a.elbow, direction);
      const forearm=squad ? directionFrom(squadArms[preset][side][1]) : direction;
      aim(a.elbow, a.wrist, forearm);
    }
    if (preset==='ginyu') {
      // Right foot planted in front, left knee down and shin behind.
      if (side==='Right') {
        aim(a.thigh,a.knee,directionFrom([-.12,-.10,1]));
        aim(a.knee,a.ankle,directionFrom([-.04,-1,.08]));
        rotateWorld(a.ankle,footRotations[side]);
      } else {
        aim(a.thigh,a.knee,directionFrom([.12,-1,-.08]));
        aim(a.knee,a.ankle,directionFrom([.05,.08,-1]));
        const toeDown=new THREE.Quaternion().setFromAxisAngle(left,THREE.MathUtils.degToRad(55));
        rotateWorld(a.ankle,footRotations[side].clone().premultiply(toeDown));
      }
    } else if (preset==='burter') {
      if (side==='Left') {
        aim(a.thigh,a.knee,directionFrom([.18,.20,1]));
        aim(a.knee,a.ankle,directionFrom([0,-1,-.25]));
      } else {
        aim(a.thigh,a.knee,directionFrom([-.1,-1,-.12]));
        aim(a.knee,a.ankle,directionFrom([0,-1,.05]));
        rotateWorld(a.ankle,footRotations[side]);
      }
    } else if(preset==='guldo'){
      model.root.updateMatrixWorld(true);
      const length=thighLengths[side]+position(a.knee).distanceTo(position(a.ankle));
      const target=position(a.thigh).addScaledVector(up,-length*.55)
        .addScaledVector(left,sign*length*.43).addScaledVector(forward,-length*.06);
      solveLeg(a,target,forward.clone().addScaledVector(left,sign*.85));
      const toeOut=new THREE.Quaternion().setFromAxisAngle(up,sign*THREE.MathUtils.degToRad(25));
      rotateWorld(a.ankle,footRotations[side].clone().premultiply(toeOut));
    } else if (squad) {
      model.root.updateMatrixWorld(true);
      const length=thighLengths[side]+position(a.knee).distanceTo(position(a.ankle));
      const crouch=preset==='guldo' ? .60 : preset==='jeice' ? .87 : .97;
      const spread=preset==='guldo' ? .42 : preset==='jeice' ? .30 : .16;
      const target=position(a.thigh).addScaledVector(up,-length*crouch)
        .addScaledVector(left,sign*length*spread)
        .addScaledVector(forward,preset==='jeice' && side==='Left' ? -length*.20 : 0);
      solveLeg(a,target,forward.clone().addScaledVector(left,sign*.3));
      rotateWorld(a.ankle,footRotations[side]);
    }
    if (preset === 'attention' && a.thigh && a.knee && a.ankle) {
      const down = up.clone().negate();
      aim(a.thigh, a.knee, down);
      aim(a.knee, a.ankle, down);
    }
    if (preset === 'wide') {
      const thigh = up.clone().negate().addScaledVector(left,sign*0.52).addScaledVector(forward,0.22);
      const shin = up.clone().negate().addScaledVector(left,sign*0.25).addScaledVector(forward,-0.20);
      aim(a.thigh,a.knee,thigh);
      aim(a.knee,a.ankle,shin);
      const toeOut = new THREE.Quaternion().setFromAxisAngle(up,sign*0.14);
      rotateWorld(a.ankle,footRotations[side].clone().premultiply(toeOut));
    }
    if (preset === 'crouch' || preset === 'lunge') {
      model.root.updateMatrixWorld(true);
      const length = position(a.thigh).distanceTo(position(a.knee))+position(a.knee).distanceTo(position(a.ankle));
      const down = preset==='crouch' ? 0.64 : 0.57;
      const spread = preset==='crouch' ? 0.18 : side==='Left' ? 0.78 : 0.34;
      const target = position(a.thigh).addScaledVector(up,-length*down)
        .addScaledVector(left,sign*length*spread).addScaledVector(forward,-length*0.04);
      solveLeg(a,target,forward.clone().addScaledVector(left,sign*0.35));
      rotateWorld(a.ankle,footRotations[side]);
    }
    if (preset === 'kneel-left' || preset === 'kneel-right') {
      const frontSide = preset==='kneel-left' ? 'Left' : 'Right';
      if (side===frontSide) {
        aim(a.thigh,a.knee,forward.clone().addScaledVector(up,-0.03).addScaledVector(left,sign*0.12));
        aim(a.knee,a.ankle,up.clone().negate().addScaledVector(forward,0.05));
        rotateWorld(a.ankle,footRotations[side]);
      } else {
        aim(a.thigh,a.knee,up.clone().negate().addScaledVector(forward,-0.15).addScaledVector(left,sign*0.10));
        aim(a.knee,a.ankle,forward.clone().negate().addScaledVector(up,-0.05));
      }
    }
    if (preset === 'slide') {
      aim(a.thigh,a.knee,up.clone().negate().addScaledVector(forward,0.65).addScaledVector(left,sign*0.12));
      aim(a.knee,a.ankle,forward.clone().negate().addScaledVector(up,-0.08).addScaledVector(left,sign*0.10));
    }
  }
  if (preset === 'wide') {
    const tilt = new THREE.Quaternion().setFromAxisAngle(left,THREE.MathUtils.degToRad(10));
    rotateWorld(rig.head,rig.head.getWorldQuaternion(new THREE.Quaternion()).premultiply(tilt));
  }
  for (const [bone, rest] of model.rest) {
    const relative = rest.clone().invert().multiply(bone.quaternion);
    const euler = new THREE.Euler().setFromQuaternion(relative, 'XYZ');
    model.angles.set(bone, [euler.x,euler.y,euler.z].map(v => Math.round(THREE.MathUtils.radToDeg(v))));
  }
  model.root.updateMatrixWorld(true);
  if (!usesLegs) return 0;
  let contact = ankleHeight();
  if (preset==='ginyu') {
    contact=Math.min(position(rig.Right.ankle).y,position(rig.Left.knee).y-thighLengths.Left*.05);
  }
  if (preset==='burter') contact=position(rig.Right.ankle).y;
  if (preset==='slide' || preset==='kneel-left' || preset==='kneel-right') {
    const knees = preset==='slide' ? ['Left','Right'] : [preset==='kneel-left' ? 'Right' : 'Left'];
    for (const side of knees) contact=Math.min(contact,position(rig[side].knee).y-thighLengths[side]*0.02);
  }
  return groundY-contact;
}
