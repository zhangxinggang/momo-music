// Mandarin syllables from SoulX-Singer phone_set.json (Apache-2.0).
// https://github.com/Soul-AILab/SoulX-Singer/blob/81aeb3ae772c70093c3de74dc23c92d983801ae4/soulxsinger/utils/phoneme/phone_set.json
const variants = `
a=145 ai=1234 an=134 ang=124 ao=1234 ba=12345 bai=1234 ban=134 bang=134 bao=1234
bei=1345 ben=134 beng=134 bi=1234 bian=1345 biao=13 bie=123 bin=14 bing=134 bo=12345
bu=34 ca=1 cai=1234 can=1234 cang=12 cao=123 ce=4 cen=2 ceng=24 cha=124
chai=12 chan=1234 chang=1234 chao=123 che=134 chen=1234 cheng=1234 chi=1234 chong=123 chou=1234
chu=1234 chuai=134 chuan=1234 chuang=1234 chui=12 chun=123 chuo=14 ci=1234 cong=12 cou=4
cu=14 cuan=124 cui=134 cun=124 cuo=124 da=1234 dai=134 dan=134 dang=134 dao=134
de=125 deng=134 di=1234 dia=3 dian=134 diao=134 die=12 ding=134 diu=1 dong=134
dou=134 du=1234 duan=134 dui=14 dun=134 duo=1234 e=1234 en=14 eng=1 er=234
fa=123 fan=1234 fang=1234 fei=1234 fen=1234 feng=1234 fo=2 fou=3 fu=1234 ga=1234
gai=134 gan=134 gang=134 gao=134 ge=1234 gei=3 gen=124 geng=134 gong=134 gou=134
gu=134 gua=134 guai=134 guan=134 guang=134 gui=134 gun=34 guo=12345 ha=1 hai=1234
han=1234 hang=12 hao=1234 he=124 hei=1 hen=234 heng=124 hong=1234 hou=1234 hu=1234
hua=124 huai=24 huan=1234 huang=1234 hui=1234 hun=124 huo=1234 ji=1234 jia=1234 jian=134
jiang=134 jiao=1234 jie=1234 jin=134 jing=134 jiong=3 jiu=134 ju=1234 juan=134 jue=12
jun=14 ka=13 kai=134 kan=134 kang=124 kao=34 ke=1234 ken=3 keng=1 kong=134
kou=134 ku=134 kua=134 kuai=34 kuan=13 kuang=1234 kui=1234 kun=134 kuo=4 la=12345
lai=24 lan=234 lang=1234 lao=1234 le=45 lei=2345 leng=234 li=234 lia=3 lian=234
liang=234 liao=1234 lie=134 lin=1234 ling=234 liu=1234 long=234 lou=234 lu=1234 lu:=234
lu:e=4 luan=234 lun=24 luo=1234 ma=12345 mai=234 man=234 mang=23 mao=1234 me=5
mei=234 men=1245 meng=234 mi=1234 mian=234 miao=1234 mie=14 min=23 ming=234 miu=4
mo=1234 mou=23 mu=234 na=2345 nai=34 nan=1234 nang=12 nao=1234 ne=45 nei=34
nen=4 neng=2 ni=1234 nian=1234 niang=24 niao=34 nie=14 nin=2 ning=234 niu=1234
nong=24 nu=234 nu:=3 nu:e=4 nuan=3 nuo=24 o=145 ou=134 pa=124 pai=124
pan=124 pang=124 pao=1234 pei=124 pen=12 peng=1234 pi=1234 pian=1234 piao=1234 pie=13
pin=1234 ping=12 po=1234 pou=12 pu=1234 qi=1234 qia=134 qian=1234 qiang=1234 qiao=1234
qie=1234 qin=1234 qing=1234 qiong=2 qiu=123 qu=1234 quan=1234 que=124 qun=12 r=5
ran=23 rang=234 rao=234 re=34 ren=234 reng=12 ri=4 rong=23 rou=24 ru=234
ruan=3 rui=34 run=4 ruo=24 sa=134 sai=14 san=134 sang=134 sao=134 se=4
sen=1 seng=1 sha=1234 shai=14 shan=134 shang=134 shao=1234 she=1234 shei=2 shen=1234
sheng=1234 shi=1234 shou=134 shu=1234 shua=13 shuai=134 shuan=14 shuang=13 shui=34 shun=34
shuo=14 si=134 song=134 sou=134 su=124 suan=14 sui=1234 sun=13 suo=13 ta=134
tai=124 tan=1234 tang=1234 tao=1234 te=4 teng=2 ti=1234 tian=123 tiao=1234 tie=134
ting=123 tong=1234 tou=124 tu=1234 tuan=12 tui=1234 tun=124 tuo=1234 wa=1234 wai=14
wan=1234 wang=1234 wei=1234 wen=1234 weng=14 wo=1345 wu=1234 xi=1234 xia=124 xian=1234
xiang=1234 xiao=1234 xie=1234 xin=14 xing=1234 xiong=12 xiu=134 xu=1234 xuan=1234 xue=1234
xun=124 ya=12345 yan=1234 yang=1234 yao=1234 ye=1234 yi=1234 yin=1234 ying=1234 yo=15
yong=134 you=1234 yu=1234 yuan=1234 yue=14 yun=1234 za=123 zai=134 zan=1234 zang=14
zao=1234 ze=24 zei=2 zen=3 zeng=14 zha=1234 zhai=1234 zhan=134 zhang=134 zhao=1234
zhe=12345 zhen=134 zheng=134 zhi=1234 zhong=134 zhou=1234 zhu=1234 zhua=13 zhuai=34 zhuan=134
zhuang=14 zhui=14 zhun=13 zhuo=12 zi=1345 zong=134 zou=134 zu=123 zuan=134 zui=34
zun=1 zuo=234
`.trim().split(/\s+/u);

export const mandarinTones = new Map(variants.map(entry => {
  const [syllable, tones] = entry.split("=");
  return [syllable, tones];
}));
