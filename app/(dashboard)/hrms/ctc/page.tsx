"use client";
import React from "react";
import AccessGate from "@/components/AccessGate";
import ModulePageFrame from "@/components/enterprise/ModulePageFrame";
import CtcSetup from "@/components/hrms/CtcSetup";
export default function CtcManagementPage(){return <AccessGate permissionKey="salary.manage"><ModulePageFrame title="CTC Management" subtitle="Save employee salary packages, compare tax regimes and keep a complete revision history."><CtcSetup/></ModulePageFrame></AccessGate>;}
