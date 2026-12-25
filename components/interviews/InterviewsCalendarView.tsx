"use client";

import React from "react";
import { Calendar, Views, dateFnsLocalizer, type View } from "react-big-calendar";
import withDragAndDrop, { type EventInteractionArgs } from "react-big-calendar/lib/addons/dragAndDrop";
import { format, parse, startOfWeek, getDay } from "date-fns";
import { enUS } from "date-fns/locale";
import "react-big-calendar/lib/css/react-big-calendar.css";
import { atsIsoDate } from "@/lib/timezones";
import type { ApplicationRow } from "@/components/interviews/interviewTypes";

export type InterviewCalendarEvent = {
  title: string;
  start: Date;
  end: Date;
  allDay: boolean;
  resource: ApplicationRow;
};

const locales = {
  "en-US": enUS,
};

const localizer = dateFnsLocalizer({
  format,
  parse,
  startOfWeek: (date: Date) => startOfWeek(date, { weekStartsOn: 1 }),
  getDay,
  locales,
});

const DnDCalendar = withDragAndDrop<InterviewCalendarEvent>(Calendar);

export default function InterviewsCalendarView({
  events,
  view,
  date,
  nowTick,
  canManage,
  onNavigate,
  onEventDrop,
  onSelectEvent,
}: {
  events: InterviewCalendarEvent[];
  view: View;
  date: Date;
  nowTick: number;
  canManage: boolean;
  onNavigate: (nextDate: Date) => void;
  onEventDrop: (args: EventInteractionArgs<InterviewCalendarEvent>) => void;
  onSelectEvent: (row: ApplicationRow) => void;
}) {
  const todayIst = atsIsoDate(nowTick);

  return (
    <div className="rounded-2xl border border-[#e2e8f0] bg-white p-4 shadow-sm">
      <DnDCalendar
        localizer={localizer}
        events={events}
        defaultView={Views.WEEK}
        view={view}
        date={date}
        onNavigate={onNavigate}
        views={[Views.DAY, Views.WEEK, Views.MONTH]}
        toolbar={false}
        startAccessor={(e) => e.start}
        endAccessor={(e) => e.end}
        step={30}
        timeslots={2}
        style={{ height: 600 }}
        draggableAccessor={(event) => {
          const r = event?.resource;
          return canManage && r?.can_edit !== false && Boolean(r?.interview_datetime) && Boolean(r?.interview_scheduled);
        }}
        eventPropGetter={(event) => {
          const r = event?.resource;
          let className = "!bg-[#0f766e] !border-[#0d5f59] !text-white";
          if (r?.interview_datetime) {
            const d = new Date(r.interview_datetime);
            const ms = d.getTime();
            const pastWindow = ms >= nowTick - 60 * 60 * 1000 && ms <= nowTick;
            const upcomingWindow = ms > nowTick && ms <= nowTick + 60 * 60 * 1000;
            const isToday = Number.isFinite(ms) && atsIsoDate(ms) === todayIst;

            if (pastWindow) className = "!bg-emerald-600 !border-emerald-700 !text-white";
            else if (upcomingWindow) className = "!bg-amber-500 !border-amber-600 !text-white";
            else if (isToday) className = "!bg-[#0d3b38] !border-[#0d3b38] !text-white";
          }
          return { className };
        }}
        onEventDrop={onEventDrop}
        onSelectEvent={(event) => {
          if (event?.resource) onSelectEvent(event.resource);
        }}
      />
    </div>
  );
}
