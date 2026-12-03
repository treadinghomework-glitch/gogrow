import React from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  ArrowUpCircle,
  Bell,
  Info,
} from 'lucide-react';
import { PriorityLevel } from '../shared/types';

const CONFIG: Record<
  PriorityLevel,
  { label: string; textClass: string; Icon: React.ComponentType<{ className?: string }> }
> = {
  P0_CRITICAL: {
    label: 'P0 Critical',
    textClass: 'text-red-700',
    Icon: AlertOctagon,
  },
  P1_URGENT: {
    label: 'P1 Urgent',
    textClass: 'text-orange-700',
    Icon: AlertTriangle,
  },
  P2_HIGH: {
    label: 'P2 High',
    textClass: 'text-amber-700',
    Icon: ArrowUpCircle,
  },
  P3_NORMAL: {
    label: 'P3 Normal',
    textClass: 'text-blue-700',
    Icon: Bell,
  },
  P4_INFORMATION: {
    label: 'P4 Info',
    textClass: 'text-slate-600',
    Icon: Info,
  },
};

export const PriorityBadge: React.FC<{ priority: PriorityLevel; compact?: boolean }> = ({
  priority,
  compact = false,
}) => {
  const cfg = CONFIG[priority] || CONFIG.P3_NORMAL;
  const Icon = cfg.Icon;
  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-semibold whitespace-nowrap ${cfg.textClass}`}>
      <Icon className="w-3.5 h-3.5 shrink-0" />
      <span>{compact ? priority.split('_')[0] : cfg.label}</span>
    </span>
  );
};
