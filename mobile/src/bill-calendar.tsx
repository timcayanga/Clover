import { useState } from "react";
import { Pressable, View } from "react-native";
import { Text } from "./app-text";
import { useTheme } from "./ui";

export function BillCalendar({ value, disabled, onSelect }: {
  value: string; disabled: boolean; onSelect: (date: string) => void;
}) {
  const { colors } = useTheme();
  const [month, setMonth] = useState(() => {
    const date = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(value + "T12:00:00") : new Date();
    return new Date(date.getFullYear(), date.getMonth(), 1);
  });
  const year = month.getFullYear(), index = month.getMonth();
  const days = new Date(year, index + 1, 0).getDate();
  const offset = month.getDay();
  return <View style={{padding:8}}>
    <View style={{flexDirection:"row", alignItems:"center", justifyContent:"space-between"}}>
      {[-1,0,1].map(step => step === 0
        ? <Text key={step} style={{color:colors.ink}}>{month.toLocaleDateString(undefined,{month:"long",year:"numeric"})}</Text>
        : <Pressable key={step} accessibilityRole="button" accessibilityLabel={step < 0 ? "Previous month" : "Next month"}
            onPress={() => setMonth(new Date(year,index+step,1))} style={{padding:12}}>
            <Text style={{color:colors.teal}}>{step < 0 ? "‹" : "›"}</Text></Pressable>)}
    </View>
    <View style={{flexDirection:"row",flexWrap:"wrap"}}>
      {["Su","Mo","Tu","We","Th","Fr","Sa"].map(day => <Text key={day} style={{width:"14.28%",textAlign:"center",color:colors.muted}}>{day}</Text>)}
      {Array.from({length:offset+days},(_,i) => {
        const day=i-offset+1;
        if (day<1) return <View key={i} style={{width:"14.28%"}}/>;
        const iso=[year,String(index+1).padStart(2,"0"),String(day).padStart(2,"0")].join("-");
        return <Pressable key={i} accessibilityRole="button" accessibilityLabel={iso} accessibilityState={{selected:value===iso}}
          disabled={disabled} onPress={() => onSelect(iso)} style={{width:"14.28%",minHeight:44,alignItems:"center",justifyContent:"center",backgroundColor:value===iso?colors.pale:undefined}}>
          <Text style={{color:colors.ink}}>{day}</Text></Pressable>;
      })}
    </View>
  </View>;
}
