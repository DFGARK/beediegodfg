'use client';
import { useEffect, useMemo, useState } from 'react';
import api from '@/lib/axios';
import { Grade } from '@/types';

// Grados y secciones reales del colegio (de la base de datos) para los selectores de filtro.
export function useGrades() {
  const [grades, setGrades] = useState<Grade[]>([]);
  useEffect(() => {
    api.get('/grades').then(r => setGrades(r.data)).catch(() => setGrades([]));
  }, []);
  const gradeNames = useMemo(() => [...new Set(grades.map(g => g.name))].sort(new Intl.Collator('es', { numeric: true }).compare), [grades]);
  const sectionsFor = (gradeName: string) =>
    [...new Set(grades.filter(g => !gradeName || g.name === gradeName).map(g => g.section))].sort();
  return { grades, gradeNames, sectionsFor };
}
