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
  const legPresets = ['wide','crouch','kneel-left','kneel-right','lunge','slide',
    'kick-left','kick-right','pitch-left','pitch-right','follow-left','follow-right'];
  const usesLegs = legPresets.includes(preset);
  const kick = preset.startsWith('kick-'), pitch = preset.startsWith('pitch-'), follow = preset.startsWith('follow-');
  const throwing = pitch || follow;
  const actionSide = preset.endsWith('-left') ? 'Left' : 'Right';
  const targetSide = actionSide==='Right' ? 1 : -1;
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
  if (['crouch','slide'].includes(preset)) {
    const torso = rig.spine || rig.head.parent;
    if (torso?.isBone) {
      const tilt = new THREE.Quaternion().setFromAxisAngle(left,THREE.MathUtils.degToRad(preset==='slide'?-28:14));
      rotateWorld(torso,torso.getWorldQuaternion(new THREE.Quaternion()).premultiply(tilt));
      model.root.updateMatrixWorld(true);
    }
  }
  if (kick && rig.spine) {
    const lean = new THREE.Quaternion().setFromAxisAngle(left,THREE.MathUtils.degToRad(-12));
    rotateWorld(rig.spine,rig.spine.getWorldQuaternion(new THREE.Quaternion()).premultiply(lean));
    model.root.updateMatrixWorld(true);
  }
  if (throwing) {
    // The stride travels toward the glove side of the original stance.
    const target = left.clone().multiplyScalar(targetSide);
    const yaw = new THREE.Quaternion().setFromAxisAngle(up,targetSide*THREE.MathUtils.degToRad(45));
    rotateWorld(rig.hip,rig.hip.getWorldQuaternion(new THREE.Quaternion()).premultiply(yaw));
    model.root.updateMatrixWorld(true);
    if (rig.spine) {
      const axis = new THREE.Vector3().crossVectors(up,target).normalize();
      const lean = new THREE.Quaternion().setFromAxisAngle(axis,THREE.MathUtils.degToRad(follow?38:9));
      rotateWorld(rig.spine,rig.spine.getWorldQuaternion(new THREE.Quaternion()).premultiply(lean));
      model.root.updateMatrixWorld(true);
    }
    const look = new THREE.Quaternion().setFromAxisAngle(up,targetSide*THREE.MathUtils.degToRad(20));
    rotateWorld(rig.head,rig.head.getWorldQuaternion(new THREE.Quaternion()).premultiply(look));
    model.root.updateMatrixWorld(true);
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
    else if (kick) direction = left.clone().multiplyScalar(sign).addScaledVector(up,-0.18)
      .addScaledVector(forward,side===actionSide?-0.55:0.25);
    else if (throwing) {
      const target=left.clone().multiplyScalar(targetSide);
      direction = side===actionSide
        ? (follow ? target.clone().multiplyScalar(0.65).addScaledVector(forward,0.45).addScaledVector(up,-0.9)
          : target.clone().multiplyScalar(-0.85).addScaledVector(up,0.12).addScaledVector(forward,0.10))
        : (follow ? target.clone().multiplyScalar(-0.3).addScaledVector(up,-0.65)
          : target.clone().multiplyScalar(0.65).addScaledVector(forward,0.25).addScaledVector(up,-0.25));
    }
    else if (preset === 'kneel-left' || preset === 'kneel-right') direction = left.clone().multiplyScalar(sign).addScaledVector(up,-0.25).addScaledVector(forward,0.12);
    else throw new Error('ポーズが見つかりません。');
    // The editor's shoulder is the arm socket. Other rigs often use a
    // separate clavicle, so rotate the upper-arm joint on those models.
    const driver = a.editorRig ? a.shoulder : a.upper;
    aim(driver, a.elbow, direction);
    if (driver !== a.upper) aim(a.upper, a.elbow, direction);
    let forearm=direction;
    if (throwing && side===actionSide) {
      const target=left.clone().multiplyScalar(targetSide);
      forearm=follow ? target.clone().multiplyScalar(0.15).addScaledVector(forward,-0.45).addScaledVector(up,-1)
        : up.clone().multiplyScalar(0.65).addScaledVector(target,-0.65).addScaledVector(forward,0.12);
    } else if (throwing && !follow) {
      forearm=forward.clone().multiplyScalar(0.45).addScaledVector(left,targetSide*0.15).addScaledVector(up,-0.55);
    }
    aim(a.elbow, a.wrist, forearm);
    if (kick) {
      if (side===actionSide) {
        aim(a.thigh,a.knee,forward.clone().multiplyScalar(0.85).addScaledVector(up,-0.55).addScaledVector(left,sign*0.08));
        aim(a.knee,a.ankle,forward.clone().addScaledVector(up,-0.16).addScaledVector(left,sign*0.05));
      } else {
        aim(a.thigh,a.knee,up.clone().negate().addScaledVector(forward,0.05));
        aim(a.knee,a.ankle,up.clone().negate());
        rotateWorld(a.ankle,footRotations[side]);
      }
    }
    if (throwing) {
      const target=left.clone().multiplyScalar(targetSide), lead=side!==actionSide;
      if (lead) {
        aim(a.thigh,a.knee,target.clone().multiplyScalar(0.85).addScaledVector(up,-0.72));
        aim(a.knee,a.ankle,target.clone().multiplyScalar(0.20).addScaledVector(up,-1));
        const turn=new THREE.Quaternion().setFromAxisAngle(up,targetSide*THREE.MathUtils.degToRad(55));
        rotateWorld(a.ankle,footRotations[side].clone().premultiply(turn));
      } else if (follow) {
        aim(a.thigh,a.knee,target.clone().multiplyScalar(-0.75).addScaledVector(up,0.12));
        aim(a.knee,a.ankle,target.clone().multiplyScalar(-0.70).addScaledVector(up,0.65));
      } else {
        aim(a.thigh,a.knee,target.clone().multiplyScalar(-0.85).addScaledVector(up,-0.70));
        aim(a.knee,a.ankle,target.clone().multiplyScalar(-0.85).addScaledVector(up,-0.60));
      }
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
  let contact = kick ? position(rig[actionSide==='Left'?'Right':'Left'].ankle).y
    : throwing ? position(rig[actionSide==='Left'?'Right':'Left'].ankle).y : ankleHeight();
  if (preset==='slide' || preset==='kneel-left' || preset==='kneel-right') {
    const knees = preset==='slide' ? ['Left','Right'] : [preset==='kneel-left' ? 'Right' : 'Left'];
    for (const side of knees) contact=Math.min(contact,position(rig[side].knee).y-thighLengths[side]*0.02);
  }
  return groundY-contact;
}
