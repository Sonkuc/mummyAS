import { isGuestMode } from "@/lib/guest";
import { showAlert } from "@/components/showAlert";
import CheckButton from "@/components/CheckButton";
import CustomHeader from "@/components/CustomHeader";
import DateSelector from "@/components/DateSelector";
import DeleteButton from "@/components/DeleteButton";
import HideButton from "@/components/HideButton";
import { formatDateLocal, toIsoDate } from "@/components/IsoFormatDate";
import MainScreenContainer from "@/components/MainScreenContainer";
import MyTextInput from "@/components/MyTextInput";
import { WeightHeight } from "@/components/storage/interfaces";
import Subtitle from "@/components/Subtitle";
import Title from "@/components/Title";
import ValidatedDateInput from "@/components/ValidDateInput";
import { useChild } from "@/contexts/ChildContext";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useLocalSearchParams, useRouter } from "expo-router";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { ScrollView, View } from "react-native";

export default function WeightHeightEdit() {
  const { whId } = useLocalSearchParams<{ whId: string }>();
  const router = useRouter();

  const [date, setDate] = useState(formatDateLocal(new Date()));   
  const [originalDate, setOriginalDate] = useState<string | null>(null);
  const [weight, setWeight] = useState("");
  const [height, setHeight] = useState("");
  const [head, setHead] = useState("");
  const [foot, setFoot] = useState("");
  const [clothes, setClothes] = useState("");
  const { selectedChildId, selectedChild, updateWeightHeightRecord } = useChild();
  const [isSaving, setIsSaving] = useState(false);
  
  const [hideMode, setHideMode] = useState(false);
  const HIDE_MODE_KEY = "hideMode";

  const currentWhRecord = useMemo(() => {
    // Server při každém uložení přiděluje měřením nová ID, proto i hledání podle data
    return selectedChild?.wh?.find((wh: WeightHeight) => wh.id === whId)
      ?? selectedChild?.wh?.find((wh: WeightHeight) => wh.date === originalDate);
  }, [whId, originalDate, selectedChild]);

  const validateNumberInput = (text: string) => {
    let cleaned = text.replace(/[^0-9.,]/g, "").replace(",", ".");
    const [integer, decimal] = cleaned.split(".");
    cleaned = integer + (decimal !== undefined ? "." + decimal.slice(0, 2) : "");
    return cleaned.startsWith(".") ? "0" + cleaned : cleaned;
  };

  useEffect(() => {
    AsyncStorage.getItem(HIDE_MODE_KEY)
      .then(stored => stored && setHideMode(JSON.parse(stored)))
      .catch(e => console.error("Chyba při načítání hideMode:", e));
  }, []);

  const toggleHideMode = async () => {
    const newValue = !hideMode;
    setHideMode(newValue);
    try {
      if (!isGuestMode()) await AsyncStorage.setItem(HIDE_MODE_KEY, JSON.stringify(newValue));
    } catch (e) {
      console.error("Chyba při ukládání hideMode:", e);
    }
  };

  // Formulář naplnit jen jednou – načtení dat na pozadí nesmí přepsat rozepsané změny
  const isInitialized = useRef(false);

  useEffect(() => {
    if (currentWhRecord && !isInitialized.current) {
      isInitialized.current = true;
      const formatForInput = (val: any) => {
        if (val === null || val === undefined) return "";
        return String(val).replace(".", ",");
      };

      setWeight(formatForInput(currentWhRecord.weight));
      setHeight(formatForInput(currentWhRecord.height));
      setHead(formatForInput(currentWhRecord.head));
      setFoot(formatForInput(currentWhRecord.foot));
      setClothes(currentWhRecord.clothes ? String(currentWhRecord.clothes) : "");

      let rawDate = currentWhRecord.date;
      if (rawDate.includes("/") || rawDate.includes(".")) {
        rawDate = toIsoDate(rawDate);
      }
      if (!rawDate || rawDate.includes("undefined")) {
        rawDate = formatDateLocal(new Date());
      }

      setDate(rawDate);
      setOriginalDate(rawDate);
    }
  }, [currentWhRecord]);
        
const handleSave = async () => {
  if (!selectedChildId || !currentWhRecord || !selectedChild || isSaving) return;
  
  const dateExists = selectedChild.wh?.some(
    (wh: any) => wh.id !== currentWhRecord.id && wh.date === date
  );   

  if (dateExists) {
    showAlert("Chyba", "Záznam pro toto datum už existuje.");
    return;
  }

  if (![weight, height, head, foot, clothes].some(v => v.trim())) {
    showAlert("Chybí údaje", "Vyplň aspoň jednu hodnotu.");
    return;
  }

  setIsSaving(true);
  try {
    const parseNum = (val: string) => {
      const cleaned = val.replace(",", ".");
      return cleaned === "" ? null : Number(cleaned);
    };

    // pouze DATA pro záznam
    const updatedData = {
      date: date,
      weight: parseNum(weight),
      height: parseNum(height),
      head: parseNum(head),
      foot: foot.trim() || null,
      clothes: clothes.trim() || null,
    };

    await updateWeightHeightRecord(selectedChildId, currentWhRecord.id, updatedData);

    router.back();
  } catch (error) {
    console.error("Chyba při ukládání:", error);
    showAlert("Chyba", "Nepodařilo se aktualizovat data.");
  } finally {
    setIsSaving(false);
  }
};

  return (
    <MainScreenContainer>
      <CustomHeader>
        {selectedChildId ? (
          <DeleteButton 
            type="wh" 
            childId={selectedChildId} 
            recordId={currentWhRecord?.id ?? whId}
            onDeleteSuccess={() => router.replace("/actions/weight-height")}              />
        ) : null}
      </CustomHeader>
      <ScrollView contentContainerStyle={{ paddingBottom: 100 }}>
        <Title>Upravit záznam</Title>
        <Subtitle>Datum</Subtitle>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
          <View style={{ width: "80%" }}>
            <ValidatedDateInput
              value={date}
              onChange={(val) => val && setDate(val)}
              birthISO={selectedChild?.birthDate ?? null}
              fallbackOnError="original"
              originalValue={originalDate ?? undefined}
            />
          </View>
          <DateSelector
            date={new Date(date)}
            onChange={(newDate) => {
              setDate(formatDateLocal(newDate));
            }}
            birthISO={selectedChild ? selectedChild.birthDate : null}
          />
        </View>

        <Subtitle>Váha</Subtitle>
        <MyTextInput
          placeholder="Váha v kg"
          value={weight}
          keyboardType="numeric"
          onChangeText={(textW) => setWeight(validateNumberInput(textW))}
        />

        <Subtitle>Výška</Subtitle>
        <MyTextInput
          placeholder="Výška v cm"
          value={height}
          keyboardType="numeric"
          onChangeText={(textH) => setHeight(validateNumberInput(textH))}
        />

        <View style={{alignSelf: "flex-end", right: 10}}>
          <HideButton 
            hideMode={hideMode}
            onPress={toggleHideMode}
          />
        </View>
        {!hideMode && (
          <>
            <Subtitle style={{marginTop: -20}}>Obvod hlavy</Subtitle>
            <MyTextInput
              placeholder="Obvod v cm"
              value={head}
              keyboardType="numeric"
              onChangeText={(textHead) => setHead(validateNumberInput(textHead))}
            />

            <Subtitle>Velikost chodidla</Subtitle>
            <MyTextInput
              placeholder="Velikost nohy"
              value={foot}
              keyboardType="numeric"
              onChangeText={(textF) => setFoot(validateNumberInput(textF))}
            />

            <Subtitle>Velikost oblečení</Subtitle>
            <MyTextInput
              placeholder="Konfekční velikost"
              value={clothes}
              keyboardType="numeric"
              onChangeText={(textC) => setClothes(validateNumberInput(textC))}
            />
          </>
        )}    
        <CheckButton onPress = {handleSave} />
      </ScrollView>
    </MainScreenContainer>
  );
}