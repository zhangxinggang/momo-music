import { getJyutpingList } from "to-jyutping";
import { LyricResponseError } from "@momo/music-core";

// Available tone variants in the desktop SoulX-Singer vocabulary.
const tones = new Map(`
aa=123 aai=13 aak=1 aap=3 aat=3 aau=23 ai=123 ak=1 am=123 ang=1
au=123 baa=12346 baai=1236 baak=1236 baan=126 baat=3 baau=123 bai=36 bak=1 bam=1
ban=1236 bang=1 bat=16 be=1 bei=1236 beng=236 bik=1 bin=1236 bing=126 bit=136
biu=12 bo=13 bok=136 bong=126 bou=1236 bui=136 buk=16 bun=1236 but=6 caa=134
caai=124 caak=13 caam=1234 caan=1234 caang=23 caap=3 caat=34 caau=12 cai=134 cak=1
cam=124 can=1234 cang=4 cap=1 cat=1 cau=1234 ce=1234 cek=3 ceng=12 ceoi=1234
ceon=124 ceot=1 ci=12345 cik=14 cim=14 cin=1245 cing=1234 cit=3 ciu=1234 co=12345
coek=3 coeng=1234 coi=1234 cong=1234 cou=12345 cuk=1 cung=1245 cyu=2345 cyun=1234 cyut=3
daa=12 daai=236 daam=1236 daan=1236 daap=36 daat=6 dai=12346 dak=16 dan=6 dang=123
dat=6 dau=1236 de=12 dei=26 dek=6 deng=26 deoi=1236 deon=16 deu=6 di=1
dik=16 dim=236 din=126 ding=1236 dip=26 dit=36 diu=136 do=126 doek=3 doi=26
dok=6 dong=1236 dou=1236 duk=16 dung=1236 dyun=1236 dyut=36 ei=6 faa=123 faai=3
faan=12346 faat=3 fai=13 fan=123456 fat=16 fau=246 fe=1 fei=124 fo=123 fok=3
fong=1234 fu=123456 fui=13 fuk=16 fun=12 fung=1346 fut=3 gaa=123 gaai=123 gaak=3
gaam=123 gaan=123 gaang=1 gaap=3 gaau=123 gai=123 gam=123 gan=126 gang=123 gap=1
gat=1 gau=1236 ge=3 gei=1236 geng=23 geoi=1236 gik=16 gim=1236 gin=1236 ging=1236
gip=3 git=36 giu=1236 go=1234 goek=3 goeng=1 goi=123 gok=1234 gon=123 gong=123
got=3 gou=123 gu=1234 gui=6 guk=126 gun=123 gung=12346 gwaa=123 gwaai=123 gwaak=3
gwaan=13 gwaat=3 gwai=1236 gwan=1236 gwang=1 gwat=16 gwek=4 gwo=123 gwok=3 gwong=12
gyun=1236 haa=12456 haai=1456 haak=13 haam=346 haan=46 haang=4 haap=36 haau=1236 hai=246
hak=1 ham=12346 han=246 hang=1246 hap=126 hat=16 hau=2456 he=3 hei=123 hek=3
heng=16 heoi=123 hi=1 him=123 hin=123 hing=13 hip=3 hit=3 hiu=12 ho=1246
hoeng=123 hoi=126 hok=36 hon=123456 hong=1246 hot=3 hou=2346 huk=16 hung=1234 hyun=13
hyut=3 jaa=1356 jaak=3 jai=56 jam=12346 jan=123456 jap=16 jat=126 jau=123456 je=2456
jeoi=56 jeon=6 ji=123456 jik=16 jim=123456 jin=12346 jing=12346 jip=36 jit=36 jiu=12346
jo=1 joek=36 joeng=12456 juk=126 jung=12456 jyu=12456 jyun=123456 jyut=26 kaa=13 kaat=1
kaau=3 kai=123 kam=14 kan=45 kap=16 kat=1 kau=134 ke=4 kei=12345 kek=6
keoi=145 kin=4 king=1245 kit=3 kiu=12345 koek=36 koeng=45 koi=3 kok=3 kong=3
ku=1 kui=2 kuk=1 kung=4 kut=3 kwaa=13 kwaang=13 kwai=145 kwan=1234 kwik=1
kwok=3 kwong=34 kyun=4 kyut=3 laa=134 laai=126 laak=6 laam=2456 laan=2456 laang=15
laap=6 laat=36 laau=4 lai=456 lak=6 lam=1245 lat=1 lau=12456 le=24 lei=12456
lek=1 leng=35 leoi=456 leon=246 leot=26 leu=5 li=1 lik=16 lim=2456 lin=246
ling=12456 lip=6 lit=6 liu=2456 lo=124 loek=26 loeng=2456 loi=4 lok=136 long=12456
lou=2456 luk=126 lung=456 lyun=246 lyut=36 m=4 maa=123456 maai=456 maak=3 maan=12456
maang=456 maau=1456 mai=1456 mak=6 man=12456 mang=24 mat=126 mau=456 me=12 mei=12456
meng=26 mik=6 min=2456 ming=456 mit=6 miu=1456 mo=1246 mok=126 mong=456 mou=12456
mui=2456 muk=6 mun=2456 mung=1246 mut=36 naa=45 naai=245 naam=45 naan=46 naap=6
naat=6 naau=456 nai=4 nam=2 nang=4 nap=1 nau=125 ne=1 nei=456 neoi=1245
neot=6 ng=456 ngaa=456 ngaai=46 ngaak=6 ngaam=4 ngaan=456 ngaang=6 ngaau=45 ngai=456
ngam=4 ngan=4 ngau=145 ngo=2456 ngoi=246 ngok=36 ngon=6 ngong=4 ngou=46 ni=1
nik=16 nim=16 nin=24 ning=4 nip=6 niu=5 no=46 noeng=24 noi=6 nok=6
nong=4 nou=456 nung=4 nyun=56 o=12 oi=123 ok=3 on=13 ong=3 ou=3
paa=34 paai=234 paak=23 paan=13 paang=45 paau=1234 pai=1 pan=34 pang=4 pat=1
pau=2 pei=12345 pek=3 peng=14 pik=1 pin=1234 ping=134 pit=3 piu=13 po=234
pok=13 pong=4 pou=1245 pui=1345 puk=1 pun=1234 pung=234 put=3 saa=12 saai=123
saam=1 saan=1234 saang=124 saap=36 saat=3 saau=123 sai=1236 sak=1 sam=1236 san=1456
sang=13 sap=16 sat=16 sau=12346 se=123456 sei=23 sek=36 seng=124 seoi=123456 seon=1346
seot=16 si=123456 sik=16 sim=246 sin=1346 sing=12346 sip=3 sit=36 siu=12346 so=124
soek=3 soeng=123456 soi=1 sok=3 song=123 sou=123 suk=16 sung=1234 syu=12346 syun=12345
syut=3 taa=1 taai=1235 taam=12345 taan=12346 taap=3 taat=3 tai=1234 tam=45 tan=1
tang=4 tau=1234 tek=3 teng=15 teoi=1234 teon=15 tik=1 tim=1245 tin=124 ting=12345
tip=123 tit=3 tiu=1345 to=145 toe=35 toi=1245 tok=3 tong=1234 tou=12345 tuk=1
tung=1234 tyun=4 tyut=3 uk=1 waa=12456 waai=146 waak=6 waan=12456 waang=4 waat=36
wai=123456 wan=123456 wang=4 wat=1 wik=6 wing=456 wo=146 wok=6 wong=12456 wu=12346
wui=1246 wun=2456 wut=6 zaa=13 zaai=13 zaak=36 zaam=236 zaan=236 zaang=1 zaap=36
zaat=3 zaau=1236 zai=1236 zak=1 zam=123 zan=136 zang=126 zap=1 zat=16 zau=1236
ze=123456 zek=3 zeng=1236 zeoi=1236 zeon=1236 zi=1236 zik=16 zim=126 zin=1236 zing=1236
zip=3 zit=136 ziu=1236 zo=236 zoek=236 zoeng=1236 zoi=1236 zok=36 zong=136 zou=126
zuk=16 zung=1236 zyu=1236 zyun=1236 zyut=36
`.trim().split(/\s+/).map(pair=>pair.split("=") as [string,string]));

export function cantonesePhones(text:string) {
  return text.split(/[^\p{Script=Han}]+/u).filter(Boolean).flatMap(line => {
    const units = getJyutpingList(line);
    if (units.length !== [...line].length) throw new LyricResponseError("粤拼与汉字无法逐字对齐。");
    return units.map(([char,syllable]) => {
      const base = syllable?.slice(0,-1) ?? "";
      const available = tones.get(base);
      if (!syllable || !available) throw new LyricResponseError(`歌手缺少「${char}」的粤语读音，请换一个字。`);
      const tone = syllable.slice(-1);
      return "yue_" + base + (available.includes(tone) ? tone : available[0]);
    });
  });
}
