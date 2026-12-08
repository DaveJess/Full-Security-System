"use client";
import React from "react";
import RuleBuilder from "@/components/RuleBuilder";
import { PageHeader } from "@/components/ui";

export default function RulesPage() {
  return (
    <>
      <PageHeader title="Operations Rules" subtitle="Set how trucks are prioritised and how many may be inside at once. Changes apply to the live queue immediately, with no code deployment." />
      <RuleBuilder />
    </>
  );
}
