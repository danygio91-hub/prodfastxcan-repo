"use client";

import * as React from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/components/auth/AuthProvider";
import { useHardwareQrScanner } from "@/hooks/useHardwareQrScanner";
import { extractOrderPfToken } from "@/lib/qr-scanner-utils";
import { getGlobalSettings } from "@/lib/settings-actions";
import {
  DEFAULT_GLOBAL_SETTINGS,
  getProblemTypesForScope,
  type ProductionProblemType,
} from "@/lib/settings-types";
import { createProductionProblemReport } from "@/app/report-problem/actions";
import {
  AlertTriangle,
  Loader2,
  Wrench,
  Boxes,
  ShieldCheck,
  MessageSquare,
  QrCode,
  X,
} from "lucide-react";

const problemReportSchema = z.object({
  problemType: z.string().min(1, {
    message: "È necessario selezionare un tipo di problema.",
  }),
  jobOrderPF: z.string().max(80, { message: "Codice commessa troppo lungo." }).optional(),
  notes: z.string().max(500, { message: "Le note non possono superare i 500 caratteri." }).optional(),
});

type ProblemReportFormValues = z.infer<typeof problemReportSchema>;

interface ProblemReportFormProps {
  onSuccess?: (values: ProblemReportFormValues) => void;
  onCancel?: () => void;
  showTitle?: boolean;
}

function getProblemIcon(id: string) {
  const upper = id.toUpperCase();
  if (upper.includes("FERMO") || upper.includes("MACCHIN")) return Wrench;
  if (upper.includes("MATERIAL")) return Boxes;
  if (upper.includes("QUALIT")) return ShieldCheck;
  if (upper === "ALTRO") return MessageSquare;
  return AlertTriangle;
}

export default function ProblemReportForm({ onSuccess, onCancel, showTitle = true }: ProblemReportFormProps) {
  const { toast } = useToast();
  const { operator, user } = useAuth();
  const [isSubmitting, setIsSubmitting] = React.useState(false);
  const [problemTypes, setProblemTypes] = React.useState<ProductionProblemType[]>(
    DEFAULT_GLOBAL_SETTINGS.productionProblemTypes
  );

  React.useEffect(() => {
    let active = true;
    getGlobalSettings()
      .then((settings) => {
        if (active) {
          setProblemTypes(getProblemTypesForScope(settings, "production"));
        }
      })
      .catch(() => {
        // Mantiene i motivi di default in caso di errore di rete
      });
    return () => {
      active = false;
    };
  }, []);

  const form = useForm<ProblemReportFormValues>({
    resolver: zodResolver(problemReportSchema),
    defaultValues: {
      problemType: "",
      jobOrderPF: "",
      notes: "",
    },
  });

  const watchedProblemType = form.watch("problemType");
  const watchedJobOrderPF = form.watch("jobOrderPF");

  // Supporto diretto pistola USB HID per compilare automaticamente il codice commessa/PF da QR ODL
  useHardwareQrScanner({
    enabled: !isSubmitting,
    priority: 10,
    onScan: (rawPayload) => {
      const parsed = extractOrderPfToken(rawPayload);
      if (!parsed.ok) {
        if (parsed.isLayoutAnomaly) {
          toast({
            title: "Layout Tastiera Pistola",
            description: parsed.error,
            variant: "destructive",
          });
        }
        return;
      }
      form.setValue("jobOrderPF", parsed.ordinePF, { shouldDirty: true });
      toast({
        title: "Commessa Rilevata",
        description: `Codice ${parsed.ordinePF} inserito nella segnalazione.`,
      });
    },
  });

  async function onSubmit(values: ProblemReportFormValues) {
    const operatorId = operator?.id || user?.uid || "";
    const operatorName = operator?.nome || user?.email || "Operatore";

    if (!operatorId) {
      toast({
        title: "Sessione non valida",
        description: "Effettua nuovamente il login prima di inviare una segnalazione.",
        variant: "destructive",
      });
      return;
    }

    const matchedType = problemTypes.find(
      (pt) => pt.id === values.problemType || pt.label === values.problemType
    );
    const problemLabel = matchedType ? matchedType.label : values.problemType;

    setIsSubmitting(true);
    const result = await createProductionProblemReport({
      problemType: problemLabel,
      jobOrderPF: values.jobOrderPF,
      notes: values.notes,
      operatorId,
      operatorName,
    });
    setIsSubmitting(false);

    if (!result.success) {
      toast({
        title: "Errore Invio Segnalazione",
        description: result.message,
        variant: "destructive",
      });
      return;
    }

    toast({
      title: "Segnalazione Inviata",
      description: "La segnalazione è stata registrata per l'ufficio. La commessa resta operativa.",
    });

    if (onSuccess) {
      onSuccess(values);
    }
    form.reset({ problemType: "", jobOrderPF: "", notes: "" });
  }

  return (
    <Card className="w-full shadow-lg border-0 bg-transparent">
      {showTitle && (
        <CardHeader>
          <div className="flex items-center space-x-3">
            <AlertTriangle className="h-8 w-8 text-destructive" />
            <div>
              <CardTitle className="text-2xl font-headline">Segnala un Problema di Produzione</CardTitle>
              <CardDescription>
                Invia una segnalazione rapida all&apos;ufficio senza bloccare la commessa in lavorazione.
              </CardDescription>
            </div>
          </div>
        </CardHeader>
      )}
      <Form {...form}>
        <form onSubmit={form.handleSubmit(onSubmit)}>
          <CardContent className="space-y-6 pt-6">
            <FormField
              control={form.control}
              name="jobOrderPF"
              render={({ field }) => (
                <FormItem>
                  <FormLabel className="flex items-center justify-between text-sm font-semibold">
                    <span>Commessa / Codice PF (Opzionale)</span>
                    <span className="inline-flex items-center gap-1 text-xs font-normal text-muted-foreground">
                      <QrCode className="h-3.5 w-3.5" /> Scansione QR Pistola attiva
                    </span>
                  </FormLabel>
                  <div className="relative">
                    <FormControl>
                      <Input
                        placeholder="Es. 1010/PF — oppure spara il QR dell'ODL"
                        {...field}
                        value={field.value ?? ""}
                        className="pr-9"
                      />
                    </FormControl>
                    {watchedJobOrderPF && (
                      <button
                        type="button"
                        onClick={() => form.setValue("jobOrderPF", "")}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                        aria-label="Svuota codice commessa"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="problemType"
              render={({ field }) => (
                <FormItem className="space-y-3">
                  <FormLabel className="text-base font-semibold">Qual è il problema?</FormLabel>
                  <FormControl>
                    <RadioGroup
                      onValueChange={field.onChange}
                      value={field.value}
                      className="grid grid-cols-1 sm:grid-cols-2 gap-4"
                    >
                      {problemTypes.map((pt) => {
                        const Icon = getProblemIcon(pt.id);
                        const itemDomId = `problem-type-${pt.id}`;
                        const isSelected = field.value === pt.id;
                        return (
                          <FormItem key={pt.id}>
                            <FormControl>
                              <RadioGroupItem value={pt.id} id={itemDomId} className="sr-only" />
                            </FormControl>
                            <Label
                              htmlFor={itemDomId}
                              className={`flex flex-col items-center justify-center rounded-md border-2 bg-popover p-4 hover:bg-accent hover:text-accent-foreground cursor-pointer text-center transition-colors ${
                                isSelected ? "border-primary bg-primary/5" : "border-muted"
                              }`}
                            >
                              <Icon className="mb-3 h-6 w-6" />
                              {pt.label}
                            </Label>
                          </FormItem>
                        );
                      })}
                    </RadioGroup>
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            {watchedProblemType && (
              <FormField
                control={form.control}
                name="notes"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Note Aggiuntive (Opzionale)</FormLabel>
                    <FormControl>
                      <Textarea
                        placeholder="Descrivi brevemente il problema..."
                        rows={3}
                        {...field}
                        value={field.value ?? ""}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            )}
          </CardContent>
          <CardFooter className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
            {onCancel && (
              <Button type="button" variant="outline" onClick={onCancel}>
                Annulla
              </Button>
            )}
            <Button
              type="submit"
              variant="destructive"
              className="w-full sm:w-auto"
              disabled={isSubmitting || !watchedProblemType}
            >
              {isSubmitting ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <AlertTriangle className="mr-2 h-4 w-4" />
              )}
              {isSubmitting ? "Invio..." : "Conferma Segnalazione"}
            </Button>
          </CardFooter>
        </form>
      </Form>
    </Card>
  );
}
