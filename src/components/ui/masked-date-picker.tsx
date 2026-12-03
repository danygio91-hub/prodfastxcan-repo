"use client";

import * as React from "react";
import { format, isValid } from "date-fns";
import { CalendarIcon } from "lucide-react";

import { cn, commitDateInputMask, formatToDateInputMask, stepDateInputMask } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";

interface MaskedDatePickerProps {
  value?: Date | null;
  onChange: (date?: Date | null) => void;
  onRawChange?: (formatted: string) => void;
  placeholder?: string;
  className?: string;
  calendarButtonClassName?: string;
  disabled?: boolean;
  id?: string;
  autoFocus?: boolean;
  hideCalendar?: boolean;
  disabledDate?: (date: Date) => boolean;
  onKeyDown?: (e: React.KeyboardEvent<HTMLInputElement>, committedDate?: Date | null) => void;
}

export function MaskedDatePicker({
  value,
  onChange,
  onRawChange,
  placeholder = "GG/MM/AAAA",
  className,
  calendarButtonClassName,
  disabled,
  id,
  autoFocus,
  hideCalendar = false,
  disabledDate,
  onKeyDown,
}: MaskedDatePickerProps) {
  const externalFormatted = value && isValid(value) ? format(value, "dd/MM/yyyy") : "";
  const [inputValue, setInputValue] = React.useState<string>(externalFormatted);
  const [isCalendarOpen, setIsCalendarOpen] = React.useState(false);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const isEditingRef = React.useRef(false);
  const hasTypedSinceFocusRef = React.useRef(false);

  // Sync internal input value when external 'value' changes ONLY when not actively typing
  React.useEffect(() => {
    const isFocused =
      isEditingRef.current ||
      (typeof document !== "undefined" && document.activeElement === inputRef.current);
    if (isFocused) return;

    setInputValue((prev) => (prev === externalFormatted ? prev : externalFormatted));
  }, [externalFormatted]);

  // Support reliable autoFocus inside Popovers/Dialogs
  React.useEffect(() => {
    if (!autoFocus || disabled) return;
    const rafId = requestAnimationFrame(() => {
      if (inputRef.current && document.activeElement !== inputRef.current) {
        inputRef.current.focus();
      }
    });
    return () => cancelAnimationFrame(rafId);
  }, [autoFocus, disabled]);

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    hasTypedSinceFocusRef.current = true;
    const rawVal = e.target.value;
    const { formatted, completeDate } = stepDateInputMask(rawVal);
    setInputValue(formatted);
    onRawChange?.(formatted);

    if (completeDate && isValid(completeDate)) {
      const currentRef = value && isValid(value) ? format(value, "dd/MM/yyyy") : "";
      if (formatted !== currentRef) {
        onChange(completeDate);
      }
    } else if (formatted.length === 0) {
      onChange(null);
    }
    // Non chiamare onChange(null) sulle lunghezze intermedie (1..9), evitando che useEffect([externalFormatted]) azzeri la prima cifra
  };

  const handleFocus = (e: React.FocusEvent<HTMLInputElement>) => {
    isEditingRef.current = true;
    hasTypedSinceFocusRef.current = false;
    const target = e.currentTarget;
    target.select();
    requestAnimationFrame(() => {
      if (!hasTypedSinceFocusRef.current && document.activeElement === target) {
        target.select();
      }
    });
  };

  const handleBlur = (e: React.FocusEvent<HTMLInputElement>) => {
    isEditingRef.current = false;
    const { formatted, committedDate } = commitDateInputMask(e.currentTarget.value, value);
    setInputValue(formatted);
    onRawChange?.(formatted);

    const currentFormatted = value && isValid(value) ? format(value, "dd/MM/yyyy") : "";
    const committedFormatted =
      committedDate && isValid(committedDate) ? format(committedDate, "dd/MM/yyyy") : "";
    if (committedFormatted !== currentFormatted) {
      onChange(committedDate);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.ctrlKey || e.altKey || e.metaKey) {
      onKeyDown?.(e);
      return;
    }

    if (e.key === "Escape") {
      if (isCalendarOpen) {
        e.stopPropagation();
        setIsCalendarOpen(false);
        return;
      }
      onKeyDown?.(e);
      return;
    }

    if (e.key === "Enter") {
      const { formatted, committedDate } = commitDateInputMask(e.currentTarget.value, value);
      setInputValue(formatted);
      onRawChange?.(formatted);
      const currentFormatted = value && isValid(value) ? format(value, "dd/MM/yyyy") : "";
      const committedFormatted =
        committedDate && isValid(committedDate) ? format(committedDate, "dd/MM/yyyy") : "";
      if (committedFormatted !== currentFormatted) {
        onChange(committedDate);
      }
      onKeyDown?.(e, committedDate);
      return;
    }

    if (e.key === "Backspace") {
      const target = e.currentTarget;
      const start = target.selectionStart;
      const end = target.selectionEnd;
      // Se il cursore è posizionato subito dopo uno slash nel mezzo della stringa (es. "12/|12/2026"),
      // rimuove anche la cifra precedente allo slash evitando blocchi sul separatore
      if (
        start !== null &&
        end !== null &&
        start === end &&
        start >= 2 &&
        target.value[start - 1] === "/"
      ) {
        e.preventDefault();
        hasTypedSinceFocusRef.current = true;
        const nextRaw = target.value.slice(0, start - 2) + target.value.slice(start);
        const { formatted, completeDate } = stepDateInputMask(nextRaw);
        setInputValue(formatted);
        onRawChange?.(formatted);
        if (completeDate && isValid(completeDate)) {
          onChange(completeDate);
        } else if (formatted.length === 0) {
          onChange(null);
        }
        const nextCursor = Math.max(0, start - 2);
        requestAnimationFrame(() => {
          target.setSelectionRange(nextCursor, nextCursor);
        });
        return;
      }
    }

    if (/^[0-9]$/.test(e.key)) {
      hasTypedSinceFocusRef.current = true;
      const target = e.currentTarget;
      // Se non c'è selezione e la lunghezza è già al limite (10), sovrascriviamo partendo dalla prima cifra senza svuotare il valore padre
      if (target.selectionStart === target.selectionEnd && target.value.length >= 10) {
        if (target.selectionStart === 0 || target.selectionStart === 10) {
          e.preventDefault();
          const formatted = formatToDateInputMask(e.key);
          setInputValue(formatted);
          onRawChange?.(formatted);
          requestAnimationFrame(() => {
            target.setSelectionRange(formatted.length, formatted.length);
          });
        }
      }
      return;
    }

    onKeyDown?.(e);
  };

  return (
    <div className="relative flex items-center w-full">
      <input
        ref={inputRef}
        id={id}
        data-masked-date="true"
        type="text"
        inputMode="numeric"
        value={inputValue}
        onChange={handleInputChange}
        onFocus={handleFocus}
        onBlur={handleBlur}
        onKeyDown={handleKeyDown}
        placeholder={placeholder}
        disabled={disabled}
        autoFocus={autoFocus}
        maxLength={10}
        className={cn(
          "flex h-9 w-full rounded-md border border-input bg-background px-2.5 py-1 text-xs shadow-xs transition-colors",
          "text-gray-900 dark:text-gray-100",
          "placeholder:text-gray-400 dark:placeholder:text-gray-500 placeholder:opacity-100",
          "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
          "disabled:cursor-not-allowed disabled:opacity-50 font-mono",
          !hideCalendar && "pr-7",
          className?.includes("bg-red-50") && "text-gray-900 font-medium",
          className
        )}
      />
      {!hideCalendar && (
        <div className="absolute right-0 flex items-center pr-1 h-full">
          <Popover open={isCalendarOpen} onOpenChange={setIsCalendarOpen}>
            <PopoverTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className={cn("h-6 w-6 hover:bg-muted p-0", calendarButtonClassName)}
                disabled={disabled}
                type="button"
                tabIndex={-1}
              >
                <CalendarIcon className="h-3.5 w-3.5 text-muted-foreground" />
                <span className="sr-only">Apri calendario</span>
              </Button>
            </PopoverTrigger>
            <PopoverContent
              data-masked-date-calendar="true"
              className="w-auto p-0 z-[120]"
              align="end"
            >
              <Calendar
                mode="single"
                selected={value || undefined}
                disabled={disabledDate}
                onSelect={(date) => {
                  isEditingRef.current = false;
                  setIsCalendarOpen(false);
                  if (date && isValid(date)) {
                    const formatted = format(date, "dd/MM/yyyy");
                    setInputValue(formatted);
                    onRawChange?.(formatted);
                    onChange(date);
                  } else {
                    setInputValue("");
                    onRawChange?.("");
                    onChange(null);
                  }
                }}
                initialFocus
              />
            </PopoverContent>
          </Popover>
        </div>
      )}
    </div>
  );
}
