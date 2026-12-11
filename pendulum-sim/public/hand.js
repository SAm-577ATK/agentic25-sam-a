// Spring-damper "hand" (drag control law), extracted from app.js so it can
// be exercised headlessly (scripted pointer paths) without a DOM.
//
// The hand grabs one link (dragIndex) and applies a bounded PD torque to
// that link's generalized coordinate, pulling its angle toward the angle
// of the pointer as seen from the previous joint (the pivot for link 0).
// There is deliberately NO hard kinematic pin and NO per-sub-step
// projection: pinning a link to a moving pointer with estimated
// accelerations forms a feedback loop through the upstream joints (their
// motion changes the desired angle, which changes the estimated hand
// acceleration, which whips the upstream links harder) and pumps energy in
// until the chain explodes into violent chaos. A clamped spring torque
// cannot do that: it is continuous, bounded, and the whole system remains
// an ordinary ODE that the adaptive DP5(4) stepper integrates stably.
//
// The torque is computed in pixel space (the same space the canvas uses),
// from explicit inputs: the sim state, the link params, the previous
// joint position, the pointer position, and the pointer / previous-joint
// velocities (px/s). This keeps the module DOM-free and testable.

import { angleFromOffset, massMatrix, unwrapNear } from "./physics.js";

const GRAB_SLACK = 18; // px of extra tolerance around a bob when grabbing

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

export function createHand(config = {}) {
  const wn = config.wn ?? 38; // grip stiffness frequency (rad/s)
  const zeta = config.zeta ?? 1.15; // grip damping ratio (~1 = critical)
  const maxAlpha = config.maxAlpha ?? 320; // max applied angular acceleration (rad/s^2)
  const maxDragOmega = config.maxDragOmega ?? 25; // clamp on the analytic velocity feedforward (rad/s)

  let dragIndex = -1;
  let dragPointer = null;
  let dragPointerVel = { x: 0, y: 0 };

  return {
    /** Begin dragging link `index`, with the pointer at `pointer`. */
    begin(index, pointer) {
      dragIndex = index;
      dragPointer = { x: pointer.x, y: pointer.y };
      dragPointerVel = { x: 0, y: 0 };
      return index;
    },
    /** Update the pointer position (called on every pointer move). */
    setPointer(pointer) {
      if (dragIndex < 0) return;
      dragPointer = { x: pointer.x, y: pointer.y };
    },
    setPointerVel(vel) {
      if (dragIndex < 0) return;
      dragPointerVel = { x: vel.x, y: vel.y };
    },
    /** Release the grab: no more torque is applied. */
    end() {
      dragIndex = -1;
      dragPointer = null;
      dragPointerVel = { x: 0, y: 0 };
    },
    isDragging() {
      return dragIndex >= 0;
    },
    dragIndex() {
      return dragIndex;
    },
    getPointer() {
      return dragPointer ? { ...dragPointer } : null;
    },
    /** Generalized torques for the hand, or null when not dragging.
     *
     * ctx = { state, params, prevJoint, pointer, pointerVel, prevJointVel }
     * `state` is the n-link state ({ thetas, omegas }), `params` the link
     * params, `prevJoint` the pixel position of the joint before the
     * dragged link (the pivot for link 0), `pointer` the pixel position
     * of the pointer, and `pointerVel` / `prevJointVel` the velocities
     * in px/s.
     */
    torque(ctx) {
      if (dragIndex < 0 || !ctx || !ctx.pointer) return null;
      const { state, params, prevJoint, pointer, pointerVel, prevJointVel } = ctx;
      if (!prevJoint) return null;
      const dx = pointer.x - prevJoint.x;
      const dy = pointer.y - prevJoint.y;
      const dist2 = dx * dx + dy * dy;
      if (dist2 < GRAB_SLACK * GRAB_SLACK) return null; // pointer on the previous joint

      const desired = unwrapNear(angleFromOffset(dx, dy), state.thetas[dragIndex]);
      const err = desired - state.thetas[dragIndex];

      // Analytic desired angular velocity for feedforward: the rate of
      // change of atan2(dx, dy) given the pointer velocity relative to
      // the (moving) previous joint:  w_des = (dy*v_x - dx*v_y) / (dx^2+dy^2).
      const relVx = pointerVel.x - prevJointVel.x;
      const relVy = pointerVel.y - prevJointVel.y;
      const desiredOmega = clamp((dy * relVx - dx * relVy) / dist2, -maxDragOmega, maxDragOmega);

      // PD control toward the desired angle: +stiffness on (desired - theta),
      // -damping on (omega - w_desired). (Sign matters: inverted, the hand
      // pushes the bob away from the pointer.)
      const alphaHand = clamp(
        wn * wn * err - 2 * zeta * wn * (state.omegas[dragIndex] - desiredOmega),
        -maxAlpha,
        maxAlpha,
      );
      // The applied generalized torque is the mass-matrix diagonal entry
      // times the clamped angular acceleration.
      const M = massMatrix(state.thetas, params);
      const torques = new Array(state.thetas.length).fill(0);
      torques[dragIndex] = M[dragIndex][dragIndex] * alphaHand;
      return torques;
    },
  };
}
