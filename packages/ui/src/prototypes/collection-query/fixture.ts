import {
  ArchiveIcon,
  CalendarClockIcon,
  CircleCheckIcon,
  CircleSlashIcon,
  CircleStopIcon,
  ClockIcon,
  EyeIcon,
  GaugeIcon,
  ListChecksIcon,
  Rows3Icon,
  TextIcon,
  UsersIcon,
} from "@workspace/ui/icons";

import type { CollectionField, CollectionFieldOption } from "./query";

export type CollectionItem = {
  readonly id: string;
  readonly title: string;
  readonly status: string;
  readonly priority: string;
  readonly assignee: string | null;
  readonly labels: readonly string[];
  readonly archived: boolean;
  readonly dueDate: string | null;
  readonly estimate: number | null;
};

const options = (values: readonly string[]): readonly CollectionFieldOption[] =>
  values.map((value) => ({ label: value, value }));

const STATUS_OPTIONS: readonly CollectionFieldOption[] = [
  {
    icon: CircleSlashIcon,
    label: "To do",
    value: "todo",
  },
  {
    icon: ClockIcon,
    iconClassName: "text-warning",
    label: "In progress",
    value: "in-progress",
  },
  {
    icon: EyeIcon,
    iconClassName: "text-info",
    label: "In review",
    value: "in-review",
  },
  {
    icon: CircleCheckIcon,
    iconClassName: "text-success",
    label: "Done",
    value: "done",
  },
];

const PRIORITY_OPTIONS: readonly CollectionFieldOption[] = [
  { label: "Low", value: "low" },
  { label: "Medium", value: "medium" },
  { label: "High", value: "high" },
  { label: "Urgent", value: "urgent" },
];

const ASSIGNEE_OPTIONS = options([
  "Avery",
  "Casey",
  "Jordan",
  "Morgan",
  "Riley",
]);

const LABEL_OPTIONS: readonly CollectionFieldOption[] = [
  { label: "Design", value: "design" },
  { label: "Docs", value: "docs" },
  { label: "Frontend", value: "frontend" },
  { label: "Backend", value: "backend" },
  { label: "Ops", value: "ops" },
  { label: "Research", value: "research" },
];

export const ITEMS: readonly CollectionItem[] = [
  {
    archived: false,
    assignee: "Avery",
    dueDate: "2027-01-10",
    estimate: 5,
    id: "item-01",
    labels: ["design", "frontend"],
    priority: "high",
    status: "in-progress",
    title: "Design token audit",
  },
  {
    archived: false,
    assignee: "Jordan",
    dueDate: "2027-01-04",
    estimate: 8,
    id: "item-02",
    labels: ["backend", "frontend"],
    priority: "urgent",
    status: "in-review",
    title: "Fix payment retry flow",
  },
  {
    archived: false,
    assignee: null,
    dueDate: "2027-02-15",
    estimate: 3,
    id: "item-03",
    labels: ["docs"],
    priority: "medium",
    status: "todo",
    title: "Write onboarding guide",
  },
  {
    archived: false,
    assignee: "Riley",
    dueDate: null,
    estimate: 2,
    id: "item-04",
    labels: ["ops"],
    priority: "low",
    status: "done",
    title: "Archive old exports",
  },
  {
    archived: false,
    assignee: "Morgan",
    dueDate: "2027-01-22",
    estimate: 5,
    id: "item-05",
    labels: ["design", "research"],
    priority: "high",
    status: "todo",
    title: "Research keyboard navigation",
  },
  {
    archived: false,
    assignee: "Avery",
    dueDate: "2027-03-01",
    estimate: 13,
    id: "item-06",
    labels: ["backend"],
    priority: "high",
    status: "in-progress",
    title: "Migrate legacy settings",
  },
  {
    archived: true,
    assignee: null,
    dueDate: "2026-11-20",
    estimate: 0,
    id: "item-07",
    labels: [],
    priority: "low",
    status: "done",
    title: "Clean up unused feature flags",
  },
  {
    archived: false,
    assignee: "Morgan",
    dueDate: null,
    estimate: null,
    id: "item-08",
    labels: ["design", "docs", "frontend"],
    priority: "medium",
    status: "todo",
    title:
      "Document the migration path for teams moving from the old workspace to the new one",
  },
  {
    archived: false,
    assignee: "Riley",
    dueDate: "2027-01-15",
    estimate: 8,
    id: "item-09",
    labels: ["backend", "research"],
    priority: "urgent",
    status: "in-progress",
    title: "Investigate slow search results",
  },
  {
    archived: false,
    assignee: "Casey",
    dueDate: "2027-02-28",
    estimate: 2,
    id: "item-10",
    labels: ["docs", "ops"],
    priority: "low",
    status: "todo",
    title: "Update release checklist",
  },
  {
    archived: false,
    assignee: "Jordan",
    dueDate: "2027-01-30",
    estimate: 3,
    id: "item-11",
    labels: ["design", "frontend"],
    priority: "medium",
    status: "in-review",
    title: "Add empty states for filters",
  },
  {
    archived: true,
    assignee: "Casey",
    dueDate: null,
    estimate: 5,
    id: "item-12",
    labels: ["frontend", "ops"],
    priority: "low",
    status: "done",
    title: "Retire the old dashboard",
  },
  {
    archived: false,
    assignee: null,
    dueDate: "2027-02-05",
    estimate: 5,
    id: "item-13",
    labels: ["research"],
    priority: "high",
    status: "todo",
    title: "Audit notification settings",
  },
  {
    archived: false,
    assignee: "Avery",
    dueDate: "2027-01-18",
    estimate: null,
    id: "item-14",
    labels: ["backend", "ops"],
    priority: "medium",
    status: "in-progress",
    title: "Test the import path",
  },
];

export const FIELDS: readonly CollectionField<CollectionItem>[] = [
  {
    getValue: (item) => item.title,
    icon: TextIcon,
    id: "title",
    label: "Title",
    type: "text",
  },
  {
    getValue: (item) => item.status,
    icon: CircleStopIcon,
    id: "status",
    label: "Status",
    options: STATUS_OPTIONS,
    type: "single-select",
  },
  {
    getValue: (item) => item.priority,
    icon: Rows3Icon,
    id: "priority",
    label: "Priority",
    options: PRIORITY_OPTIONS,
    type: "single-select",
  },
  {
    getValue: (item) => item.assignee,
    icon: UsersIcon,
    id: "assignee",
    label: "Assignee",
    options: ASSIGNEE_OPTIONS,
    type: "single-select",
  },
  {
    getValue: (item) => item.labels,
    icon: ListChecksIcon,
    id: "labels",
    label: "Labels",
    options: LABEL_OPTIONS,
    sortable: false,
    type: "multi-select",
  },
  {
    getValue: (item) => item.archived,
    icon: ArchiveIcon,
    id: "archived",
    label: "Archived",
    type: "boolean",
  },
  {
    getValue: (item) => item.dueDate,
    icon: CalendarClockIcon,
    id: "dueDate",
    label: "Due date",
    type: "date",
  },
  {
    getValue: (item) => item.estimate,
    icon: GaugeIcon,
    id: "estimate",
    label: "Estimate",
    type: "number",
  },
];
