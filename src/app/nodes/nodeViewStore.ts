/**
 * Round 24, Y1: the view area shows the 3D view or the node view (a 3D | Nodes switch for now; movable, closable
 * windows later), and the node view's level (the car, or inside a corner design).
 */
import { create } from 'zustand';
import type { NodeLevel } from './graph';

export const useNodeView = create<{ on: boolean; level: NodeLevel }>(() => ({ on: false, level: 'car' }));

export const setNodesOn = (on: boolean) => useNodeView.setState({ on });
export const setNodeLevel = (level: NodeLevel) => useNodeView.setState({ level });
