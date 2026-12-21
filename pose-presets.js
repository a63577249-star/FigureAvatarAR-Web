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
    head: find('head', '頭')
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
  if (preset === 'wide' && !supportsWideStance(model.bones)) throw new Error('脚の関節を特定できません。');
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
  const groundY = preset === 'wide' ? ankleHeight() : 0;
  const footRotations = preset === 'wide' ? Object.fromEntries(['Left','Right'].map(side =>
    [side,rig[side].ankle.getWorldQuaternion(new THREE.Quaternion())])) : {};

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
  for (const side of ['Left','Right']) {
    const a = rig[side], sign = side === 'Left' ? 1 : -1;
    let direction;
    if (preset === 't') direction = left.clone().multiplyScalar(sign);
    else if (preset === 'up') direction = up.clone().addScaledVector(left, sign*0.18);
    else if (preset === 'forward') direction = forward.clone().addScaledVector(left, sign*0.10);
    else if (preset === 'a') direction = up.clone().multiplyScalar(-1).addScaledVector(left, sign*0.72);
    else if (preset === 'attention') direction = up.clone().multiplyScalar(-1).addScaledVector(left, sign*0.10);
    else if (preset === 'wide') direction = up.clone().negate().addScaledVector(left,sign*0.40).addScaledVector(forward,-0.12);
    else throw new Error('ポーズが見つかりません。');
    // The editor's shoulder is the arm socket. Other rigs often use a
    // separate clavicle, so rotate the upper-arm joint on those models.
    const driver = a.editorRig ? a.shoulder : a.upper;
    aim(driver, a.elbow, direction);
    if (driver !== a.upper) aim(a.upper, a.elbow, direction);
    aim(a.elbow, a.wrist, direction);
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
  return preset === 'wide' ? Math.max(0,groundY-ankleHeight()) : 0;
}
